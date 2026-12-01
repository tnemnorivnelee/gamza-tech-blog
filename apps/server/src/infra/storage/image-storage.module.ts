import { S3Client } from '@aws-sdk/client-s3';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { ImageStorage } from './image-storage.js';
import { bucketUrlOf, S3ImageStorage } from './s3-image-storage.js';
import { UnconfiguredImageStorage } from './unconfigured-image-storage.js';

// 이미지 저장소를 내보내는 모듈이다. { provide: ImageStorage, useFactory }는 "ImageStorage를 달라는 곳에는 이 함수가 만든 것을 넣어 준다"는 뜻이고,
// inject는 그 함수에 넘길 재료다(RedisModule과 같은 방식).
// S3_BUCKET이 있으면 S3 어댑터, 없으면 설정되지 않은 저장소다. 운영에서는 S3_BUCKET이 필수라서 부팅 때 막힌다(env.validation.ts).
// 시험은 overrideProvider로 가짜를 끼운다.
@Module({
  providers: [
    {
      provide: ImageStorage,
      inject: [ConfigService],
      useFactory: (
        config: ConfigService<EnvironmentVariables, true>,
      ): ImageStorage => {
        const bucket = config.get('S3_BUCKET', { infer: true });
        if (!bucket) return new UnconfiguredImageStorage();

        const region = config.get('S3_REGION', { infer: true });
        const endpoint = config.get('S3_ENDPOINT', { infer: true });
        // 자격 증명은 넣지 않는다. SDK가 환경변수(AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY)나 서버의 역할에서 찾는다.
        // 엔드포인트가 있으면 시험용 서버라서 경로 방식(주소에 버킷 이름이 경로로 들어감)으로 접속한다.
        const client = new S3Client({
          region,
          endpoint,
          forcePathStyle: endpoint !== undefined,
        });
        return new S3ImageStorage(
          client,
          bucket,
          bucketUrlOf(bucket, region, endpoint),
        );
      },
    },
  ],
  exports: [ImageStorage],
})
export class ImageStorageModule {}
