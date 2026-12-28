import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { CommonModule } from '../../src/common/common.module.js';
import { BusinessException } from '../../src/common/error/business.exception.js';
import { ErrorCode } from '../../src/common/error/error-code.js';
import { validateEnv } from '../../src/config/env.validation.js';
import { AuthModule } from '../../src/modules/auth/auth.module.js';
import { InMemoryTokenStore } from '../../src/modules/auth/in-memory-token-store.js';
import { JwtTokenService } from '../../src/modules/auth/jwt-token.service.js';
import { TokenStore } from '../../src/modules/auth/token-store.js';
import type { PostResponse } from '../../src/modules/post/dto/post-response.dto.js';
import { PostWriteService } from '../../src/modules/post/post-write.service.js';
import { PostController } from '../../src/modules/post/post.controller.js';
import { PostService } from '../../src/modules/post/post.service.js';
import {
  type User,
  UserRepository,
} from '../../src/modules/user/user.repository.js';

const USERS = new Map<string, User>([
  ['octo', { githubId: 'octo', role: 'USER', email: null }],
  ['boss', { githubId: 'boss', role: 'ADMIN', email: null }],
  ['waiting', { githubId: 'waiting', role: 'PENDING', email: null }],
  ['newbie', { githubId: 'newbie', role: 'PRE_REGISTER', email: null }],
]);

const CREATED: PostResponse = {
  postId: 59,
  authorGithubId: 'octo',
  repositoryName: 'GamzaTechBlog',
  title: '제목',
  content: '본문',
  tags: ['Spring'],
  commitMessage: null,
  createdAt: '2026-12-02T10:11:12.345',
  updatedAt: '2026-12-02T10:11:12.345',
};

// 서비스는 가짜다. 이 시험은 요청을 서비스에 넘기는 모양, 응답 모양과 메시지, 접근 규칙, 오류 응답을 본다.
// 저장·GitHub·이미지는 post-write.service.spec.ts와 post-write.repository.spec.ts가 본다.
async function createApp() {
  const writes = { publishPost: vi.fn().mockResolvedValue(CREATED) };
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        validate: validateEnv,
      }),
      CommonModule,
      AuthModule,
    ],
    controllers: [PostController],
    providers: [
      { provide: PostService, useValue: {} },
      { provide: PostWriteService, useValue: writes },
    ],
  })
    .overrideProvider(UserRepository)
    .useValue({
      findByGithubId: (githubId: string) =>
        Promise.resolve(USERS.get(githubId)),
    })
    .overrideProvider(TokenStore)
    .useClass(InMemoryTokenStore)
    .compile();
  const app = moduleRef.createNestApplication();
  await app.listen(0);
  const baseUrl = await app.getUrl();

  const post = async (body: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${baseUrl}/api/v1/posts`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const bearer = (githubId: string) => ({
    authorization: `Bearer ${moduleRef.get(JwtTokenService).createAccessToken({ githubId, role: USERS.get(githubId)?.role ?? 'USER', sid: 'test-login' })}`,
  });
  return { app, writes, post, bearer };
}

type TestApp = Awaited<ReturnType<typeof createApp>>;

describe('POST /api/v1/posts (publishPost)', () => {
  let t: TestApp;
  const body = {
    title: '제목',
    content: '본문',
    tags: ['Spring'],
    commitMessage: '첫 글',
  };

  beforeAll(async () => {
    t = await createApp();
  });

  afterAll(() => t.app.close());

  beforeEach(() => vi.clearAllMocks());

  it('로그인한 사용자의 githubId와 본문을 넘기고, HTTP 200에 본문 status 201과 옛 메시지를 준다', async () => {
    const res = await t.post(body, t.bearer('octo'));

    expect(res.status).toBe(200);
    // commitMessage가 null이어도 칸을 지우지 않는다(옛 Jackson은 null 칸도 내보냈다).
    expect(res.body).toEqual({
      status: 201,
      message: '게시물 작성 성공',
      data: CREATED,
      timestamp: expect.any(Number),
    });
    expect(t.writes.publishPost).toHaveBeenCalledWith('octo', body);
  });

  it('ADMIN도 쓸 수 있다', async () => {
    const res = await t.post(body, t.bearer('boss'));

    expect(res.status).toBe(200);
    expect(t.writes.publishPost).toHaveBeenCalledWith('boss', body);
  });

  // 옛 컨트롤러에 @Valid가 없었다. 빈 본문도 400이 아니라 그대로 서비스에 간다(서비스·DB가 실패를 정한다).
  it('요청 본문을 검사하지 않고 그대로 넘긴다', async () => {
    await t.post({}, t.bearer('octo'));

    expect(t.writes.publishPost).toHaveBeenCalledWith('octo', {});
  });

  it('토큰이 없으면 403 J004이고 서비스를 부르지 않는다', async () => {
    const res = await t.post(body);

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ data: 'J004' });
    expect(t.writes.publishPost).not.toHaveBeenCalled();
  });

  it.each(['waiting', 'newbie'])(
    '%s(PENDING·PRE_REGISTER)는 403 J005이고 서비스를 부르지 않는다',
    async (githubId) => {
      const res = await t.post(body, t.bearer(githubId));

      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ data: 'J005' });
      expect(t.writes.publishPost).not.toHaveBeenCalled();
    },
  );

  it.each([
    [ErrorCode.GITHUB_OAUTH_TOKEN_NOT_FOUND, 404, 'G001'],
    [ErrorCode.GITHUB_OAUTH_TOKEN_INVALID, 401, 'G002'],
  ])(
    'GitHub 토큰 오류는 그 상태와 코드로 나간다 (%#)',
    async (errorCode, status, code) => {
      t.writes.publishPost.mockRejectedValueOnce(
        new BusinessException(errorCode),
      );

      const res = await t.post(body, t.bearer('octo'));

      expect(res.status).toBe(status);
      expect(res.body).toMatchObject({ status, code });
    },
  );

  it('서비스의 일반 오류는 500 C004다(내부 메시지는 응답에 싣지 않는다)', async () => {
    t.writes.publishPost.mockRejectedValueOnce(
      new Error('tags는 배열이어야 합니다'),
    );

    const res = await t.post(body, t.bearer('octo'));

    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ code: 'C004' });
    expect(JSON.stringify(res.body)).not.toContain('tags는');
  });
});
