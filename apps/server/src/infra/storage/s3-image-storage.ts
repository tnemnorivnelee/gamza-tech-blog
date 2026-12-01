import type { OnModuleDestroy } from '@nestjs/common';
import {
  DeleteObjectCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import {
  buildImageKey,
  determineContentType,
  extractKey,
} from './image-key.js';
import { type ImageFile, ImageStorage } from './image-storage.js';

// 옛 AmazonS3.getUrl(버킷, "")이 만들던 "버킷 주소"다. 올린 파일의 주소는 이 뒤에 키를 붙인 것이고(DB에 저장된다),
// 지울 때는 주소가 이것으로 시작하는지로 "우리 저장소의 파일인가"를 가린다(extractKey).
// 진짜 AWS는 버킷 이름이 주소 앞에 붙는 모양(https://버킷.s3.리전.amazonaws.com/)이다. 개발 DB의 이미지 주소 144개 중 143개가 이 모양으로
// 시작한다(나머지 하나는 GitHub 아바타). 엔드포인트를 따로 주면(S3Mock 같은 시험용 서버) 이름이 경로에 들어가는 모양(<엔드포인트>/버킷/)이다.
export function bucketUrlOf(
  bucket: string,
  region: string,
  endpoint?: string,
): string {
  if (endpoint === undefined)
    return `https://${bucket}.s3.${region}.amazonaws.com/`;
  return `${endpoint.replace(/\/+$/, '')}/${bucket}/`;
}

// 옛 S3ImageStorageImpl을 AWS SDK v3로 옮긴 이미지 저장소다. 키 규칙은 image-key.ts(가짜 저장소와 같은 함수)를 쓴다.
// SDK가 던지는 오류는 감싸지 않고 그대로 보낸다. 옛 코드도 putObject·deleteObject의 런타임 오류를 잡지 않아 500 C004가 됐고,
// 감싸서 BusinessException으로 바꾸면 deleteProfileImage가 그 오류를 "삭제 실패는 무시"로 삼켜 버린다.
// 객체 접근 권한(ACL)은 보내지 않는다. 옛 코드도 보내지 않았고, 객체 소유권을 강제한 버킷은 ACL을 보내면 거부한다.
// 읽기 공개는 버킷 정책의 몫이다(infra 단계).
export class S3ImageStorage extends ImageStorage implements OnModuleDestroy {
  // client: 시험은 주소와 자격 증명을 직접 정한 클라이언트를 넣는다. 앱은 모듈이 만든다.
  constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
    private readonly bucketUrl: string,
  ) {
    super();
  }

  async uploadFile(file: ImageFile, prefix: string): Promise<string> {
    const key = buildImageKey(prefix, file.originalName);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: file.buffer,
        ContentType: determineContentType(key),
      }),
    );
    return `${this.bucketUrl}${key}`;
  }

  // 이미 없는 키를 지워도 S3는 성공(204)으로 답한다. 주소가 우리 저장소 것이 아니면 extractKey가 500 U012를 던진다.
  async deleteByUrl(fileUrl: string): Promise<void> {
    const key = extractKey(this.bucketUrl, fileUrl);
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    );
  }

  // 앱이 닫힐 때(app.close) Nest가 부르는 종료 훅이다. SDK 클라이언트가 잡고 있는 연결을 닫는다(RedisModule과 같다).
  onModuleDestroy() {
    this.client.destroy();
  }
}
