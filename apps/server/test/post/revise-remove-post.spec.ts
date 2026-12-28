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

const REVISED: PostResponse = {
  postId: 59,
  authorGithubId: 'octo',
  repositoryName: 'GamzaTechBlog',
  title: '새 제목',
  content: '새 본문',
  tags: ['Spring'],
  commitMessage: null,
  createdAt: '2026-11-30T01:02:03.004',
  updatedAt: '2026-12-02T10:11:12.345',
};

// 서비스는 가짜다. 이 시험은 경로의 글 번호와 본문을 서비스에 넘기는 모양, 응답 모양과 메시지, 접근 규칙, 오류 응답을 본다.
// 주인 확인·이미지·저장·GitHub는 post-write.service.spec.ts와 post-write.repository.spec.ts가 본다.
async function createApp() {
  const writes = {
    revisePost: vi.fn().mockResolvedValue(REVISED),
    removePost: vi.fn().mockResolvedValue(undefined),
  };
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

  const send = async (
    method: 'PUT' | 'DELETE',
    id: string,
    headers: Record<string, string>,
    body?: unknown,
  ) => {
    const res = await fetch(`${baseUrl}/api/v1/posts/${id}`, {
      method,
      headers: { ...headers, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const bearer = (githubId: string) => ({
    authorization: `Bearer ${moduleRef.get(JwtTokenService).createAccessToken({ githubId, role: USERS.get(githubId)?.role ?? 'USER', sid: 'test-login' })}`,
  });
  return { app, writes, send, bearer };
}

type TestApp = Awaited<ReturnType<typeof createApp>>;

let t: TestApp;

beforeAll(async () => {
  t = await createApp();
});

afterAll(() => t.app.close());

beforeEach(() => vi.clearAllMocks());

// 서비스가 던지는 업무 오류는 그 상태와 코드로 나간다. 두 작업이 같은 목록을 쓴다.
const SERVICE_ERRORS = [
  [ErrorCode.POST_NOT_FOUND, 404, 'P001'],
  [ErrorCode.HANDLE_ACCESS_DENIED, 403, 'C006'],
  [ErrorCode.GITHUB_OAUTH_TOKEN_NOT_FOUND, 404, 'G001'],
  [ErrorCode.GITHUB_OAUTH_TOKEN_INVALID, 401, 'G002'],
] as const;

describe('PUT /api/v1/posts/:id (revisePost)', () => {
  const body = { title: '새 제목', content: '새 본문', tags: ['Spring'] };
  const put = (id: string, headers: Record<string, string>, payload = body) =>
    t.send('PUT', id, headers, payload);

  it('로그인한 사용자의 githubId, 글 번호, 본문을 넘기고 HTTP 200에 옛 메시지를 준다', async () => {
    const res = await put('59', t.bearer('octo'));

    expect(res.status).toBe(200);
    // commitMessage가 null이어도 칸을 지우지 않는다(옛 Jackson은 null 칸도 내보냈다).
    expect(res.body).toEqual({
      status: 200,
      message: '게시물 수정 성공',
      data: REVISED,
      timestamp: expect.any(Number),
    });
    expect(t.writes.revisePost).toHaveBeenCalledWith('octo', 59n, body);
  });

  // 남의 글인지는 서비스가 본다(ADMIN도 남의 글이면 403 C006, post-write.service.spec.ts). 여기서는 라우트가 ADMIN을 막지 않는 것만 본다.
  it('ADMIN도 부를 수 있다', async () => {
    const res = await put('59', t.bearer('boss'));

    expect(res.status).toBe(200);
    expect(t.writes.revisePost).toHaveBeenCalledWith('boss', 59n, body);
  });

  // 옛 Spring은 경로 변수를 본문보다 먼저 읽었다. 본문이 이상해도 글 번호가 틀리면 400이다.
  it('글 번호가 숫자가 아니면 400 C005이고 서비스를 부르지 않는다', async () => {
    const res = await put('abc', t.bearer('octo'), {
      ...body,
      tags: 'Spring' as unknown as string[],
    });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      status: 400,
      code: 'C005',
      errors: [{ field: 'id', value: 'abc', reason: 'typeMismatch' }],
    });
    expect(t.writes.revisePost).not.toHaveBeenCalled();
  });

  it('토큰이 없으면 403 J004이고 서비스를 부르지 않는다', async () => {
    const res = await put('59', {});

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ data: 'J004' });
    expect(t.writes.revisePost).not.toHaveBeenCalled();
  });

  it.each(['waiting', 'newbie'])(
    '%s(PENDING·PRE_REGISTER)는 403 J005이고 서비스를 부르지 않는다',
    async (githubId) => {
      const res = await put('59', t.bearer(githubId));

      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ data: 'J005' });
      expect(t.writes.revisePost).not.toHaveBeenCalled();
    },
  );

  it.each(SERVICE_ERRORS)(
    '서비스의 업무 오류는 그 상태와 코드로 나간다 (%#)',
    async (errorCode, status, code) => {
      t.writes.revisePost.mockRejectedValueOnce(
        new BusinessException(errorCode),
      );

      const res = await put('59', t.bearer('octo'));

      expect(res.status).toBe(status);
      expect(res.body).toMatchObject({ status, code });
    },
  );
});

describe('DELETE /api/v1/posts/:id (removePost)', () => {
  const remove = (id: string, headers: Record<string, string>) =>
    t.send('DELETE', id, headers);

  it('로그인한 사용자의 githubId와 글 번호를 넘기고, HTTP 200에 옛 메시지를 주며 data는 없다', async () => {
    const res = await remove('59', t.bearer('octo'));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 200,
      message: '게시물 삭제 성공',
      timestamp: expect.any(Number),
    });
    expect(t.writes.removePost).toHaveBeenCalledWith('octo', 59n);
  });

  it('글 번호가 숫자가 아니면 400 C005이고 서비스를 부르지 않는다', async () => {
    const res = await remove('1.5', t.bearer('octo'));

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'C005',
      errors: [{ field: 'id', value: '1.5', reason: 'typeMismatch' }],
    });
    expect(t.writes.removePost).not.toHaveBeenCalled();
  });

  it('토큰이 없으면 403 J004이고, PENDING은 403 J005다', async () => {
    const anonymous = await remove('59', {});
    const pending = await remove('59', t.bearer('waiting'));

    expect(anonymous).toMatchObject({ status: 403, body: { data: 'J004' } });
    expect(pending).toMatchObject({ status: 403, body: { data: 'J005' } });
    expect(t.writes.removePost).not.toHaveBeenCalled();
  });

  it.each(SERVICE_ERRORS)(
    '서비스의 업무 오류는 그 상태와 코드로 나간다 (%#)',
    async (errorCode, status, code) => {
      t.writes.removePost.mockRejectedValueOnce(
        new BusinessException(errorCode),
      );

      const res = await remove('59', t.bearer('octo'));

      expect(res.status).toBe(status);
      expect(res.body).toMatchObject({ status, code });
    },
  );
});
