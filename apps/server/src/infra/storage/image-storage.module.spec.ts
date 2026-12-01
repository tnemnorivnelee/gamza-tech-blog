import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ImageStorage } from './image-storage.js';
import { ImageStorageModule } from './image-storage.module.js';
import { S3ImageStorage } from './s3-image-storage.js';
import { UnconfiguredImageStorage } from './unconfigured-image-storage.js';

// 환경변수 값으로 ConfigService를 채운 시험 모듈을 만든다. 앱에서는 전역 ConfigModule이 하는 일이다.
const compile = (values: Record<string, unknown>) =>
  Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        load: [() => values],
      }),
      ImageStorageModule,
    ],
  }).compile();

// S3_BUCKET이 있으면 S3 어댑터를, 없으면 설정되지 않은 저장소를 준다. 설정되지 않은 저장소는 조용히 성공하지 않고 오류를 던진다.
// (실제 SDK 요청이 이어지는지는 s3-image-storage.spec.ts가 가짜 S3로 본다.)
describe('ImageStorageModule 기본 연결', () => {
  it('S3_BUCKET이 없으면 설정되지 않은 저장소를 준다', async () => {
    const moduleRef = await compile({ S3_REGION: 'ap-northeast-2' });

    expect(moduleRef.get(ImageStorage)).toBeInstanceOf(
      UnconfiguredImageStorage,
    );
    await moduleRef.close();
  });

  it('S3_BUCKET이 있으면 S3 어댑터를 준다', async () => {
    const moduleRef = await compile({
      S3_BUCKET: 'gamza-dev-images',
      S3_REGION: 'ap-northeast-2',
    });

    expect(moduleRef.get(ImageStorage)).toBeInstanceOf(S3ImageStorage);
    // 닫을 때 SDK 클라이언트도 닫힌다(onModuleDestroy).
    await moduleRef.close();
  });

  it('설정되지 않은 저장소는 올리기와 지우기 모두 일반 Error로 실패한다(전역 필터가 500 C004로 바꾼다)', async () => {
    const storage: ImageStorage = new UnconfiguredImageStorage();
    const file = { originalName: 'a.png', size: 1, buffer: Buffer.from('a') };

    await expect(storage.uploadFile(file, 'tmp_images')).rejects.toThrow(
      '이미지 저장소가 설정되지 않았다',
    );
    await expect(storage.deleteByUrl('https://x.test/a.png')).rejects.toThrow(
      '이미지 저장소가 설정되지 않았다',
    );
    await expect(
      storage.move('https://x.test/tmp_images/a.png', 'post-images/1'),
    ).rejects.toThrow('이미지 저장소가 설정되지 않았다');
  });

  // 버킷이 없으니 글 본문의 어떤 이미지 주소도 이 저장소 것으로 보지 않는다(옮기지도 지우지도 않는다).
  it('설정되지 않은 저장소는 어떤 주소도 자기 것으로 보지 않는다', () => {
    const storage: ImageStorage = new UnconfiguredImageStorage();

    expect(
      storage.ownsUrl(
        'https://example-bucket.s3.ap-northeast-2.amazonaws.com/a.png',
      ),
    ).toBe(false);
    expect(storage.ownsUrl('')).toBe(false);
  });
});
