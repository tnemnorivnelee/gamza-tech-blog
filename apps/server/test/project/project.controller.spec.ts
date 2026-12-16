import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { CommonModule } from '../../src/common/common.module.js';
import { validateEnv } from '../../src/config/env.validation.js';
import { AuthModule } from '../../src/modules/auth/auth.module.js';
import { InMemoryTokenStore } from '../../src/modules/auth/in-memory-token-store.js';
import { TokenStore } from '../../src/modules/auth/token-store.js';
import type { ProjectListResponse } from '../../src/modules/project/dto/project-list-response.dto.js';
import { ProjectController } from '../../src/modules/project/project.controller.js';
import { ProjectService } from '../../src/modules/project/project.service.js';
import { UserRepository } from '../../src/modules/user/user.repository.js';

const PROJECT: ProjectListResponse = {
  id: 1,
  title: '감자 블로그',
  snippet: '설명',
  thumbnailUrl: null,
};

// 서비스는 가짜다. 이 시험은 요청 해석(page, size), 메시지, 응답 모양, 접근 규칙을 본다.
async function createApp() {
  const service = { getAllProjects: vi.fn().mockResolvedValue([PROJECT]) };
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
    controllers: [ProjectController],
    providers: [{ provide: ProjectService, useValue: service }],
  })
    .overrideProvider(UserRepository)
    .useValue({ findByGithubId: () => Promise.resolve(undefined) })
    .overrideProvider(TokenStore)
    .useClass(InMemoryTokenStore)
    .compile();
  const app = moduleRef.createNestApplication();
  await app.listen(0);
  const baseUrl = await app.getUrl();
  const get = async (path: string) => {
    const res = await fetch(`${baseUrl}${path}`);
    return { status: res.status, body: await res.json() };
  };
  return { app, service, get };
}

describe('GET /api/v1/projects', () => {
  let t: Awaited<ReturnType<typeof createApp>>;

  beforeAll(async () => {
    t = await createApp();
  });

  afterAll(() => t.app.close());

  beforeEach(() => vi.clearAllMocks());

  it('토큰 없이도 부를 수 있고, 쪽 정보 없이 배열만 준다', async () => {
    const res = await t.get('/api/v1/projects');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 200,
      message: '프로젝트 목록 조회 성공',
      data: [PROJECT],
    });
  });

  it('기본은 0쪽 20개다', async () => {
    await t.get('/api/v1/projects');
    expect(t.service.getAllProjects).toHaveBeenCalledWith({
      page: 0,
      size: 20,
    });
  });

  it('page와 size를 반영하고, 모르는 sort는 무시한다(500이 아니다)', async () => {
    const res = await t.get('/api/v1/projects?page=2&size=5&sort=nope,asc');
    expect(res.status).toBe(200);
    expect(t.service.getAllProjects).toHaveBeenCalledWith({ page: 2, size: 5 });
  });
});
