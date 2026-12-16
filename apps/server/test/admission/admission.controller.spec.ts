import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { CommonModule } from '../../src/common/common.module.js';
import { BusinessException } from '../../src/common/error/business.exception.js';
import { ErrorCode } from '../../src/common/error/error-code.js';
import { validateEnv } from '../../src/config/env.validation.js';
import { AdmissionController } from '../../src/modules/admission/admission.controller.js';
import { AdmissionService } from '../../src/modules/admission/admission.service.js';
import { AuthModule } from '../../src/modules/auth/auth.module.js';
import { InMemoryTokenStore } from '../../src/modules/auth/in-memory-token-store.js';
import { TokenStore } from '../../src/modules/auth/token-store.js';
import { UserRepository } from '../../src/modules/user/user.repository.js';

// 서비스는 가짜다. 이 시험은 요청 검사, 메시지, 오류 응답, 접근 규칙(공개)을 본다.
async function createApp() {
  const service = { lookup: vi.fn().mockResolvedValue({ status: 'PASS' }) };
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
    controllers: [AdmissionController],
    providers: [{ provide: AdmissionService, useValue: service }],
  })
    .overrideProvider(UserRepository)
    .useValue({ findByGithubId: () => Promise.resolve(undefined) })
    .overrideProvider(TokenStore)
    .useClass(InMemoryTokenStore)
    .compile();
  const app = moduleRef.createNestApplication();
  await app.listen(0);
  const baseUrl = await app.getUrl();
  const post = async (body: unknown) => {
    const res = await fetch(`${baseUrl}/api/admissions/lookup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  return { app, service, post };
}

describe('POST /api/admissions/lookup', () => {
  let t: Awaited<ReturnType<typeof createApp>>;

  beforeAll(async () => {
    t = await createApp();
  });

  afterAll(() => t.app.close());

  beforeEach(() => vi.clearAllMocks());

  it('토큰 없이도 부를 수 있고, HTTP 200에 옛 메시지와 상태를 준다', async () => {
    const res = await t.post({ name: '감자', phone: '01012345678' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 200,
      message: '합격/불합격 조회 성공',
      data: { status: 'PASS' },
    });
    expect(t.service.lookup).toHaveBeenCalledWith({
      name: '감자',
      phone: '01012345678',
    });
  });

  it('번호 형식이 틀리면 400 C001이고 서비스를 부르지 않는다', async () => {
    const res = await t.post({ name: '감자', phone: '010-1234-5678' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'C001' });
    expect(t.service.lookup).not.toHaveBeenCalled();
  });

  it('결과가 없으면 404 AD002다', async () => {
    t.service.lookup.mockRejectedValueOnce(
      new BusinessException(ErrorCode.ADMISSION_RESULT_NOT_FOUND),
    );
    const res = await t.post({ name: '감자', phone: '01012345678' });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'AD002' });
  });
});
