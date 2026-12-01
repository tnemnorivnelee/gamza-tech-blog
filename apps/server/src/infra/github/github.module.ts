import { Module } from '@nestjs/common';
import { FetchGithubClient } from './fetch-github-client.js';
import { GithubClient } from './github-client.js';

// GitHub에 보내는 요청(GithubClient)만 내주는 모듈이다. 로그인(AuthModule)과 글 쓰기(PostModule)가 각자 가져다 쓴다.
// AuthModule이 직접 제공하면 PostModule이 AuthModule을 가져와야 해서 AuthModule → UserModule → PostModule → AuthModule 순환이 생긴다.
// 이 모듈은 다른 모듈을 가져오지 않는다(설정값은 전역 ConfigModule에서 받는다). 시험은 overrideProvider로 가짜를 끼운다.
@Module({
  providers: [{ provide: GithubClient, useClass: FetchGithubClient }],
  exports: [GithubClient],
})
export class GithubModule {}
