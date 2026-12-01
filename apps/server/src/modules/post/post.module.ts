import { Module } from '@nestjs/common';
import { ReadCacheModule } from '../../common/read-cache.module.js';
import { GithubModule } from '../../infra/github/github.module.js';
import { PrismaModule } from '../../infra/prisma/prisma.module.js';
import { ImageStorageModule } from '../../infra/storage/image-storage.module.js';
import { GithubTokenModule } from '../github-token/github-token.module.js';
import { TagModule } from '../tag/tag.module.js';
import { PostController } from './post.controller.js';
import { PostWriteRepository } from './post-write.repository.js';
import { PostWriteService } from './post-write.service.js';
import { PostRepository } from './post.repository.js';
import { PostService } from './post.service.js';

// 글 조회와 글 쓰기를 묶는 모듈이다. controllers는 라우트를 맡는 클래스, providers는 Nest가 만들어 주입해 줄 부품이다.
// PostRepository가 PrismaService를, 홈 피드가 TagService를, 읽기 캐시가 ReadCache를 필요로 해서 PrismaModule, TagModule, ReadCacheModule을 imports에 적는다.
// 글 쓰기(PostWriteService)는 GitHub 토큰(GithubTokenModule), GitHub 요청(GithubModule), 이미지 저장소(ImageStorageModule)도 쓴다.
// 이 셋은 AuthModule·UserModule을 가져오지 않아서 순환이 생기지 않는다.
// exports: 공개 프로필(UserModule)이 그 사용자의 글 목록을 PostService로 만든다.
@Module({
  imports: [
    PrismaModule,
    TagModule,
    ReadCacheModule,
    GithubTokenModule,
    GithubModule,
    ImageStorageModule,
  ],
  controllers: [PostController],
  providers: [
    PostService,
    PostRepository,
    PostWriteService,
    PostWriteRepository,
  ],
  exports: [PostService],
})
export class PostModule {}
