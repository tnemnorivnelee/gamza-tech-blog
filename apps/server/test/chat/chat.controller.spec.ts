import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { CommonModule } from '../../src/common/common.module.js';
import { validateEnv } from '../../src/config/env.validation.js';
import { AuthModule } from '../../src/modules/auth/auth.module.js';
import { InMemoryTokenStore } from '../../src/modules/auth/in-memory-token-store.js';
import { TokenStore } from '../../src/modules/auth/token-store.js';
import { ChatController } from '../../src/modules/chat/chat.controller.js';
import { ChatService } from '../../src/modules/chat/chat.service.js';
import { UserRepository } from '../../src/modules/user/user.repository.js';

// 서비스는 가짜다. 이 시험은 요청 검사, 응답 모양(ResponseDto로 감싸지 않음), 접근 규칙(공개), 오류 응답을 본다.
// 서비스의 동작(글 다듬기, 캐시)은 chat.service.spec.ts가 본다. 사용자·토큰 저장소도 가짜라서 DB와 Redis가 필요 없다.
async function createApp() {
  const service = {
    getReply: vi.fn().mockResolvedValue({ content: '반갑습니다' }),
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
    controllers: [ChatController],
    providers: [{ provide: ChatService, useValue: service }],
  })
    .overrideProvider(UserRepository)
    .useValue({ findByGithubId: () => Promise.resolve(undefined) })
    .overrideProvider(TokenStore)
    .useClass(InMemoryTokenStore)
    .compile();
  const app = moduleRef.createNestApplication();
  await app.listen(0);
  const baseUrl = await app.getUrl();
  const post = async (body: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${baseUrl}/api/v1/ai/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  return { app, service, post };
}

describe('POST /api/v1/ai/chat', () => {
  let t: Awaited<ReturnType<typeof createApp>>;

  beforeAll(async () => {
    t = await createApp();
  });

  afterAll(() => t.app.close());

  beforeEach(() => vi.clearAllMocks());

  // 옛 컨트롤러는 ResponseEntity<ChatMessageResponse>를 그대로 돌려줬다(ResponseDto로 감싸지 않음). 프론트 계약의 chat 응답도 content 하나다.
  it('토큰 없이 부를 수 있고, HTTP 200에 {content}만 준다', async () => {
    const res = await t.post({ message: '안녕' });

    expect(res).toEqual({ status: 200, body: { content: '반갑습니다' } });
    expect(t.service.getReply).toHaveBeenCalledWith('안녕');
  });

  // 공개 경로는 토큰을 읽지 않는다(옛 JwtSkipPathMatcher). 틀린 토큰을 같이 보내도 막히지 않는다.
  it('틀린 토큰을 같이 보내도 부를 수 있다', async () => {
    const res = await t.post(
      { message: '안녕' },
      { authorization: 'Bearer not-a-token' },
    );

    expect(res.status).toBe(200);
  });

  // 검사는 서비스에 가기 전이다(옛 @Valid): 위반하면 400 C001이고 서비스는 불리지 않는다.
  it.each([
    ['message가 없다', {}, ''],
    ['message가 빈 문자열이다', { message: '' }, ''],
    ['message가 공백뿐이다', { message: '  \n' }, '  \n'],
  ])('%s: 400 C001과 필수 오류', async (_label, body, value) => {
    const res = await t.post(body);

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'C001',
      errors: [
        { field: 'message', value, reason: '메시지는 비어 있을 수 없습니다.' },
      ],
    });
    expect(t.service.getReply).not.toHaveBeenCalled();
  });

  it('2001자는 400 C001과 길이 오류다', async () => {
    const message = '가'.repeat(2001);

    const res = await t.post({ message });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'C001',
      errors: [
        {
          field: 'message',
          value: message,
          reason: '메시지는 2000자를 초과할 수 없습니다.',
        },
      ],
    });
    expect(t.service.getReply).not.toHaveBeenCalled();
  });

  it('2000자는 통과한다', async () => {
    const res = await t.post({ message: '가'.repeat(2000) });

    expect(res.status).toBe(200);
  });

  // Gemini 실패나 서비스의 방어 검사 실패는 일반 오류라서 500 C004다. 내부 내용은 응답에 싣지 않는다.
  it('서비스가 일반 오류를 던지면 500 C004이고 오류 내용은 싣지 않는다', async () => {
    t.service.getReply.mockRejectedValueOnce(
      new Error('Gemini API 호출 실패: HTTP 500 / 비밀 내용'),
    );

    const res = await t.post({ message: '안녕' });

    expect(res.status).toBe(500);
    expect(res.body.code).toBe('C004');
    expect(JSON.stringify(res.body)).not.toContain('비밀 내용');
  });
});
