import { Module } from '@nestjs/common';
import { PrismaModule } from '../../infra/prisma/prisma.module.js';
import { EncryptedGithubTokenStore } from './encrypted-github-token-store.js';
import { GithubTokenRepository } from './github-token.repository.js';
import { GithubTokenStore } from './github-token-store.js';

// GitHub 토큰 보관소를 내보내는 모듈이다. 로그인(AuthModule)이 저장하고, 글 쓰기(M6-5)가 꺼내 쓴다.
// 인증 모듈 안에 두지 않은 이유: AuthModule은 UserModule을, UserModule은 PostModule을 가져온다. 글 쓰기 모듈이 AuthModule을 가져오면 순환이 생긴다.
// { provide: GithubTokenStore, useClass: ... }는 "GithubTokenStore를 달라는 곳에는 이 클래스를 만들어 넣어 준다"는 뜻이다. 시험은 overrideProvider로 가짜를 끼운다.
@Module({
  imports: [PrismaModule],
  providers: [
    GithubTokenRepository,
    { provide: GithubTokenStore, useClass: EncryptedGithubTokenStore },
  ],
  exports: [GithubTokenStore],
})
export class GithubTokenModule {}
