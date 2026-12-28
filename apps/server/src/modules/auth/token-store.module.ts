import { Module } from '@nestjs/common';
import { RedisModule } from '../../infra/redis/redis.module.js';
import { RedisTokenStore } from './redis-token-store.js';
import { TokenStore } from './token-store.js';

// 로그인 저장소(TokenStore)를 내주는 모듈이다. 로그인·재발급(AuthModule)과 탈퇴(UserModule)가 같이 쓴다.
// AuthModule이 UserModule을 imports에 적고 있어서, 거꾸로도 적으면 서로를 기다리는 순환이 된다. 그래서 따로 뗐다.
// { provide, useClass }는 "TokenStore를 달라는 곳에는 RedisTokenStore를 만들어 넣어 준다"는 뜻이다. 시험은 overrideProvider로 InMemoryTokenStore(가짜)를 끼운다.
@Module({
  imports: [RedisModule],
  providers: [{ provide: TokenStore, useClass: RedisTokenStore }],
  exports: [TokenStore],
})
export class TokenStoreModule {}
