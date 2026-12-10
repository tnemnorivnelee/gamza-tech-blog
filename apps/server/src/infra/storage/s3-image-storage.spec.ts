import { randomUUID } from 'node:crypto';
import { DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { BusinessException } from '../../common/error/business.exception.js';
import { ErrorCode } from '../../common/error/error-code.js';
import { ImageStorage } from './image-storage.js';
import { ImageStorageModule } from './image-storage.module.js';
import { bucketUrlOf, S3ImageStorage } from './s3-image-storage.js';

describe('bucketUrlOf', () => {
  // 옛 AmazonS3.getUrl(버킷, "")의 모양이다. 개발 DB의 옛 이미지 주소 144개 중 143개가 이것으로 시작한다(나머지 하나는 GitHub 아바타).
  it('엔드포인트가 없으면 진짜 AWS의 버킷 이름이 앞에 붙는 주소다', () => {
    expect(bucketUrlOf('example-bucket', 'ap-northeast-2')).toBe(
      'https://example-bucket.s3.ap-northeast-2.amazonaws.com/',
    );
  });

  it('리전이 주소에 들어간다', () => {
    expect(bucketUrlOf('b-1', 'us-east-1')).toBe(
      'https://b-1.s3.us-east-1.amazonaws.com/',
    );
  });

  it('엔드포인트가 있으면 버킷 이름이 경로에 들어간다(리전은 쓰지 않는다)', () => {
    expect(bucketUrlOf('b-1', 'ap-northeast-2', 'http://127.0.0.1:9090')).toBe(
      'http://127.0.0.1:9090/b-1/',
    );
  });

  // OCI Object Storage: 접속은 S3 호환 주소로 하고, DB에 저장하는 주소는 공개 읽기 주소다.
  it('공개 주소가 있으면 엔드포인트보다 앞서고 끝의 /는 하나만 둔다', () => {
    const pub =
      'https://objectstorage.ap-osaka-1.oraclecloud.com/n/ns/b/gamza-bucket/o';
    const compat =
      'https://ns.compat.objectstorage.ap-osaka-1.oci.customer-oci.com';
    expect(bucketUrlOf('gamza-bucket', 'ap-osaka-1', compat, pub)).toBe(
      `${pub}/`,
    );
    expect(bucketUrlOf('gamza-bucket', 'ap-osaka-1', compat, `${pub}//`)).toBe(
      `${pub}/`,
    );
  });

  it.each(['http://127.0.0.1:9090/', 'http://127.0.0.1:9090///'])(
    '엔드포인트 끝의 /는 떼고 하나만 둔다 %s',
    (endpoint) => {
      expect(bucketUrlOf('b-1', 'ap-northeast-2', endpoint)).toBe(
        'http://127.0.0.1:9090/b-1/',
      );
    },
  );
});

// 진짜 SDK 요청으로 가짜 S3(Adobe S3Mock)에 올리고 읽고 지운다. 로컬은 `yarn dev:local`이나 `docker compose ... up -d s3`가 띄운다.
// 주소와 자격 증명을 시험이 직접 정한다. 기본 자격 증명 경로를 타면 이 컴퓨터의 진짜 AWS 설정(~/.aws)이 쓰일 수 있다.
const ENDPOINT = 'http://127.0.0.1:9090';
const BUCKET = 'gamza-dev-images';

// 응답하는지 먼저 본다. 안 되면 다시 시도하지 않고 바로 false다.
async function canConnect(): Promise<boolean> {
  try {
    const res = await fetch(`${ENDPOINT}/favicon.ico`, {
      signal: AbortSignal.timeout(2000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

const reachable = await canConnect();
// 로컬에는 가짜 S3가 없을 수 있어 건너뛴다. 하지만 CI에는 서비스 컨테이너가 항상 있어야 하므로, 건너뛰지 않고 실패시킨다.
// 조용히 건너뛰면 CI가 통과해도 어댑터는 한 번도 시험되지 않는다.
if (!reachable && process.env.CI) {
  throw new Error(
    'CI인데 가짜 S3(S3Mock)에 연결할 수 없습니다. .github/workflows/ci.yml의 services.s3mock을 확인하세요.',
  );
}

const newClient = () =>
  new S3Client({
    region: 'ap-northeast-2',
    endpoint: ENDPOINT,
    forcePathStyle: true,
    credentials: { accessKeyId: 'dummy', secretAccessKey: 'dummy' },
  });

// 네트워크를 쓰지 않는다. 클라이언트는 만들기만 하고 요청을 보내지 않는다.
describe('S3ImageStorage.ownsUrl (옛 PostImageServiceUtil의 버킷 도메인 포함 검사)', () => {
  const aws = new S3ImageStorage(
    newClient(),
    'example-bucket',
    bucketUrlOf('example-bucket', 'ap-northeast-2'),
  );

  afterAll(() => {
    aws.onModuleDestroy();
  });

  it.each([
    [
      'https://example-bucket.s3.ap-northeast-2.amazonaws.com/post-images/1/a.png',
      true,
    ],
    // 옛 규칙은 "포함"이다. http든 https든, 앞에 무엇이 붙든 도메인이 들어 있으면 이 저장소의 이미지다.
    ['http://example-bucket.s3.ap-northeast-2.amazonaws.com/a.png', true],
    [
      'https://x.test/?u=example-bucket.s3.ap-northeast-2.amazonaws.com/a.png',
      true,
    ],
    ['https://other-bucket.s3.ap-northeast-2.amazonaws.com/a.png', false],
    ['https://example-bucket.s3.us-east-1.amazonaws.com/a.png', false],
    ['https://avatars.githubusercontent.com/u/1', false],
  ])('진짜 AWS 주소: %s → %s', (url, expected) => {
    expect(aws.ownsUrl(url)).toBe(expected);
  });

  it('시험용 엔드포인트는 "<호스트>/<버킷>"이 들어 있어야 한다', () => {
    const local = new S3ImageStorage(
      newClient(),
      BUCKET,
      bucketUrlOf(BUCKET, 'ap-northeast-2', ENDPOINT),
    );
    try {
      expect(local.ownsUrl(`${ENDPOINT}/${BUCKET}/tmp_images/a.png`)).toBe(
        true,
      );
      expect(local.ownsUrl(`${ENDPOINT}/other-bucket/a.png`)).toBe(false);
    } finally {
      local.onModuleDestroy();
    }
  });
});

describe.skipIf(!reachable)('S3ImageStorage (가짜 S3: S3Mock)', () => {
  const client = newClient();
  const bucketUrl = bucketUrlOf(BUCKET, 'ap-northeast-2', ENDPOINT);
  const storage = new S3ImageStorage(client, BUCKET, bucketUrl);
  // 시험마다 새 폴더 이름을 쓴다. 다른 실행이나 개발 중 올린 파일과 겹치지 않는다.
  const folder = `s3-spec-${randomUUID()}`;
  // 시험이 만든 키. 끝나면 지운다.
  const created: string[] = [];

  const file = (originalName: string, content = 'abc') => ({
    originalName,
    size: content.length,
    buffer: Buffer.from(content),
  });

  async function upload(originalName: string, content = 'abc') {
    const url = await storage.uploadFile(file(originalName, content), folder);
    created.push(url.slice(bucketUrl.length));
    return url;
  }

  afterAll(async () => {
    for (const Key of created) {
      await client.send(new DeleteObjectCommand({ Bucket: BUCKET, Key }));
    }
    client.destroy();
  });

  it('올린 파일이 주소로 읽힌다: 내용과 Content-Type이 같다', async () => {
    const url = await upload('shot.png', 'png-bytes');

    expect(url.startsWith(`${bucketUrl}${folder}/`)).toBe(true);
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(await res.text()).toBe('png-bytes');
  });

  it.each([
    ['a.jpg', 'image/jpeg'],
    ['a.JPEG', 'image/jpeg'],
    ['a.gif', 'image/gif'],
    ['notes.txt', 'application/octet-stream'],
    ['noext', 'application/octet-stream'],
  ])('%s의 Content-Type은 %s로 올라간다', async (name, contentType) => {
    const res = await fetch(await upload(name));
    expect(res.headers.get('content-type')).toBe(contentType);
  });

  it('키는 <폴더>/<UUID>_<안전한 이름>이다(한글과 공백은 _가 되고 연속된 _는 하나다)', async () => {
    const url = await upload('프로필 사진 (1).png');

    // "프로필 사진 (1).png" → 안전하지 않은 글자를 _로 → 연속된 _를 하나로 → 앞의 _를 떼면 "1_.png"다.
    expect(url.slice(bucketUrl.length)).toMatch(
      new RegExp(`^${folder}/[0-9a-f-]{36}_1_\\.png$`),
    );
    expect((await fetch(url)).status).toBe(200);
  });

  it('파일 이름이 비어 있으면 unnamed_<시각> 이름으로 올린다', async () => {
    const url = await upload('   ');

    expect(url).toMatch(/\/[0-9a-f-]{36}_unnamed_\d+$/);
    expect((await fetch(url)).status).toBe(200);
  });

  it('같은 이름을 두 번 올려도 UUID가 달라서 서로 덮어쓰지 않는다', async () => {
    const first = await upload('same.png', 'one');
    const second = await upload('same.png', 'two');

    expect(first).not.toBe(second);
    expect(await (await fetch(first)).text()).toBe('one');
    expect(await (await fetch(second)).text()).toBe('two');
  });

  it('올릴 때 객체 접근 권한(ACL) 헤더를 보내지 않는다(옛 코드도 보내지 않았다)', async () => {
    const sent: Record<string, string>[] = [];
    const spyClient = newClient();
    spyClient.middlewareStack.add(
      (next) => async (args) => {
        const request = args.request as { headers?: Record<string, string> };
        sent.push({ ...request.headers });
        return next(args);
      },
      { step: 'finalizeRequest', name: 'captureHeaders' },
    );
    const spyStorage = new S3ImageStorage(spyClient, BUCKET, bucketUrl);

    const url = await spyStorage.uploadFile(file('acl.png'), folder);
    created.push(url.slice(bucketUrl.length));
    spyClient.destroy();

    expect(sent).toHaveLength(1);
    expect(Object.keys(sent[0]).map((h) => h.toLowerCase())).not.toContain(
      'x-amz-acl',
    );
    expect(sent[0]['content-type']).toBe('image/png');
  });

  // 옛 move: 같은 버킷 안에서 복사한 뒤 원본을 지운다. 글 쓰기가 임시 이미지(tmp_images)를 글 폴더로 옮길 때 쓴다.
  describe('move', () => {
    it('옮기면 새 주소에서 같은 내용과 Content-Type으로 읽히고 원래 주소는 404다', async () => {
      const url = await upload('moved.png', 'move-bytes');
      const fileName = url.slice(url.lastIndexOf('/') + 1);
      const dest = `${folder}/post-images/7`;

      const moved = await storage.move(url, dest);
      created.push(moved.slice(bucketUrl.length));

      expect(moved).toBe(`${bucketUrl}${dest}/${fileName}`);
      const res = await fetch(moved);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/png');
      expect(await res.text()).toBe('move-bytes');
      expect((await fetch(url)).status).toBe(404);
    });

    it('원본이 없으면 원인을 로그에 남기고 U011로 던지며 대상에 아무것도 생기지 않는다', async () => {
      const error = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      const missing = `${bucketUrl}${folder}/missing.png`;
      try {
        await expect(
          storage.move(missing, `${folder}/post-images/8`),
        ).rejects.toMatchObject({
          errorCode: ErrorCode.PROFILE_IMAGE_UPLOAD_FAILED,
        });
        expect(error).toHaveBeenCalledOnce();
        expect(String(error.mock.calls[0][0])).toContain(
          `sourceKey=${folder}/missing.png`,
        );
      } finally {
        error.mockRestore();
      }
      expect(
        (await fetch(`${bucketUrl}${folder}/post-images/8/missing.png`)).status,
      ).toBe(404);
    });

    // 옛 코드는 키를 꺼낸 뒤에 try를 열었다. 그래서 이 오류는 U011로 바뀌지 않고 키 꺼내기 오류(U012) 그대로다.
    it('남의 주소는 U012로 거부한다', async () => {
      const error = await storage
        .move('https://avatars.githubusercontent.com/u/1', 'x')
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(BusinessException);
      expect(error).toMatchObject({
        errorCode: ErrorCode.PROFILE_IMAGE_DELETE_FAILED,
      });
    });

    it('대상 폴더가 비면 U011이고 원본은 그대로다', async () => {
      const url = await upload('stay.png', 'stay');

      await expect(storage.move(url, '  ')).rejects.toMatchObject({
        errorCode: ErrorCode.PROFILE_IMAGE_UPLOAD_FAILED,
      });
      expect(await (await fetch(url)).text()).toBe('stay');
    });
  });

  it('주소로 지우면 파일이 사라진다', async () => {
    const url = await upload('gone.png');
    expect((await fetch(url)).status).toBe(200);

    await storage.deleteByUrl(url);

    expect((await fetch(url)).status).toBe(404);
  });

  it('이미 없는 파일을 지워도 오류가 아니다(S3의 deleteObject처럼)', async () => {
    const url = await upload('twice.png');

    await storage.deleteByUrl(url);
    await expect(storage.deleteByUrl(url)).resolves.toBeUndefined();
  });

  it('지우기는 주소가 가리키는 파일만 지운다', async () => {
    const keep = await upload('keep.png');
    const drop = await upload('drop.png');

    await storage.deleteByUrl(drop);

    expect((await fetch(keep)).status).toBe(200);
  });

  // 옛 extractKey: 이 저장소의 주소로 시작하지 않으면 500 U012다(예: GitHub 아바타 주소를 가진 사용자).
  it.each([
    'https://avatars.githubusercontent.com/u/1?v=4',
    'https://other-bucket.s3.ap-northeast-2.amazonaws.com/profile-images/a.png',
    `http://127.0.0.1:9090/other-bucket/${folder}/a.png`,
    '',
    '   ',
  ])('이 저장소의 주소가 아니면 500 U012다: %s', async (fileUrl) => {
    await expect(storage.deleteByUrl(fileUrl)).rejects.toMatchObject({
      errorCode: ErrorCode.PROFILE_IMAGE_DELETE_FAILED,
    });
  });

  it('버킷 주소 자체(키가 비어 있음)도 500 U012다', async () => {
    await expect(storage.deleteByUrl(bucketUrl)).rejects.toMatchObject({
      errorCode: ErrorCode.PROFILE_IMAGE_DELETE_FAILED,
    });
  });

  // SDK 오류를 감싸서 BusinessException으로 바꾸면, deleteProfileImage가 BusinessException만 삼키는 규칙 때문에 진짜 삭제 실패가 성공으로 보인다.
  it('저장소 오류는 감싸지 않고 그대로 던진다(올리기)', async () => {
    const missing = new S3ImageStorage(
      client,
      'no-such-bucket-for-spec',
      bucketUrlOf('no-such-bucket-for-spec', 'ap-northeast-2', ENDPOINT),
    );

    const error: unknown = await missing
      .uploadFile(file('a.png'), folder)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(BusinessException);
    expect((error as Error).name).toBe('NoSuchBucket');
  });

  it('저장소 오류는 감싸지 않고 그대로 던진다(지우기)', async () => {
    const missingUrl = bucketUrlOf(
      'no-such-bucket-for-spec',
      'ap-northeast-2',
      ENDPOINT,
    );
    const missing = new S3ImageStorage(
      client,
      'no-such-bucket-for-spec',
      missingUrl,
    );

    const error: unknown = await missing
      .deleteByUrl(`${missingUrl}${folder}/a.png`)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(BusinessException);
    expect((error as Error).name).toBe('NoSuchBucket');
  });

  it('앱이 닫히면 SDK 클라이언트를 닫는다', () => {
    const spyClient = newClient();
    const destroy = vi.spyOn(spyClient, 'destroy');

    new S3ImageStorage(spyClient, BUCKET, bucketUrl).onModuleDestroy();

    expect(destroy).toHaveBeenCalledTimes(1);
  });
});

// 환경변수가 모듈을 거쳐 어댑터까지 이어지는지 본다(리전·엔드포인트·경로 방식·버킷 주소). 엔드포인트에 localhost를 쓰는 이유:
// 경로 방식을 끄면 SDK가 버킷 이름을 호스트에 붙여(버킷.localhost) 닿지 못한다. IP 주소는 SDK가 알아서 경로 방식을 써서 이 차이를 가린다.
describe.skipIf(!reachable)('ImageStorageModule → S3 (가짜 S3: S3Mock)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('S3_BUCKET과 S3_ENDPOINT를 주면 그 서버에 올리고, 주소는 <엔드포인트>/<버킷>/<키>다', async () => {
    // 자격 증명은 모듈이 넣지 않는다(SDK 기본 경로가 환경변수를 읽는다). 시험은 가짜 값을 넣어, 이 컴퓨터의 진짜 설정에 기대지 않는다.
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'dummy');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'dummy');
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              S3_BUCKET: BUCKET,
              S3_REGION: 'ap-northeast-2',
              S3_ENDPOINT: 'http://localhost:9090',
            }),
          ],
        }),
        ImageStorageModule,
      ],
    }).compile();
    const storage = moduleRef.get(ImageStorage);
    expect(storage).toBeInstanceOf(S3ImageStorage);

    const folder = `s3-spec-${randomUUID()}`;
    const url = await storage.uploadFile(
      { originalName: 'wired.png', size: 3, buffer: Buffer.from('abc') },
      folder,
    );
    try {
      expect(url.startsWith(`http://localhost:9090/${BUCKET}/${folder}/`)).toBe(
        true,
      );
      const res = await fetch(url);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('abc');
    } finally {
      await storage.deleteByUrl(url);
      await moduleRef.close();
    }
    expect((await fetch(url)).status).toBe(404);
  });
});
