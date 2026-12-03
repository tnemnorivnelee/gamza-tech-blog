import { readdirSync } from 'node:fs';
import type { Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Redis } from 'ioredis';
import { AppModule } from './app.module.js';
import { FetchGithubClient } from './infra/github/fetch-github-client.js';
import { GithubClient } from './infra/github/github-client.js';
import { JwtTokenService } from './modules/auth/jwt-token.service.js';
import { RedisTokenStore } from './modules/auth/redis-token-store.js';
import { TokenStore } from './modules/auth/token-store.js';
import { PrismaUserRepository } from './modules/user/prisma-user.repository.js';
import { UserRepository } from './modules/user/user.repository.js';

describe('AppModule', () => {
  it('환경변수 검증을 포함해 모듈이 조립된다', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    expect(moduleRef).toBeDefined();
    // 생성자 주입이 vitest의 변환에서도 풀리는지(데코레이터 메타데이터) 확인한다.
    expect(moduleRef.get(JwtTokenService)).toBeInstanceOf(JwtTokenService);
    // 사용자 저장소의 기본 구현은 Prisma다(user.module.ts). 연결은 첫 쿼리 때 열려서 DB 없이도 조립된다.
    expect(moduleRef.get(UserRepository)).toBeInstanceOf(PrismaUserRepository);
    // 토큰 저장소는 Redis 구현이다(auth.module.ts).
    expect(moduleRef.get(TokenStore)).toBeInstanceOf(RedisTokenStore);
    // GitHub 요청 클라이언트는 fetch 구현이다(auth.module.ts). 환경변수가 비어 있어도 만들어지고, 부를 때 막힌다.
    expect(moduleRef.get(GithubClient)).toBeInstanceOf(FetchGithubClient);
    // 옮긴 컨트롤러가 앱에 실제로 등록됐는지 본다. 다른 시험은 컨트롤러를 직접 넣어서, 모듈 등록을 빠뜨려도 통과한다.
    // 목록을 손으로 적으면 새 컨트롤러를 빠뜨리기 쉬워서(글 이미지·프로필 이미지·챗봇이 실제로 빠졌었다), src의 *.controller.ts를 모두 찾아서 본다.
    const controllers = await controllersUnderSrc();
    expect(controllers.map((controller) => controller.name)).toEqual(
      expect.arrayContaining(['PostController', 'ChatController']),
    );
    for (const controller of controllers) {
      expect(
        moduleRef.get(controller, { strict: false }),
        `${controller.name}이 AppModule에 등록되지 않았다`,
      ).toBeInstanceOf(controller);
    }
    // 연결은 첫 명령을 보낼 때 열린다(lazyConnect). 그래서 이 시험은 Redis 없이도 끝나고, 앱을 닫으면 연결 객체도 끝난다.
    const redis = moduleRef.get(Redis);
    expect(redis.status).toBe('wait');
    await moduleRef.close();
    expect(redis.status).toBe('end');
  });
});

// src 아래 *.controller.ts가 내보내는 컨트롤러 클래스를 모두 모은다(이름이 Controller로 끝나는 내보내기).
async function controllersUnderSrc(): Promise<Type[]> {
  const files = readdirSync(new URL('.', import.meta.url), {
    recursive: true,
    encoding: 'utf8',
  }).filter((file) => file.endsWith('.controller.ts'));
  const found: Type[] = [];
  for (const file of files) {
    const exported = (await import(`./${file}`)) as Record<string, unknown>;
    for (const [name, value] of Object.entries(exported))
      if (name.endsWith('Controller') && typeof value === 'function')
        found.push(value as Type);
  }
  return found;
}
