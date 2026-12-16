import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import {
  databaseReachable as reachable,
  databaseUrl as url,
} from '../../../test/support/test-database.js';
import { ProjectRepository } from './project.repository.js';

// 진짜 MySQL로 하는 시험이다. 정렬과 쪽 나누기는 가짜로는 증명할 수 없다.
// 시험이 만든 사용자의 githubId 접두사다. 다른 DB 시험의 접두사와 겹치지 않는다.
const PREFIX = 'project_test_';

// 시험 프로젝트의 만든 시각은 2099년이다. 복원한 실제 프로젝트보다 늦어서 최신순에서 맨 앞에 온다.
const at = (seconds: number) => new Date(Date.UTC(2099, 0, 1, 0, 0, seconds));
const NOW = new Date(Date.UTC(2099, 0, 1));

describe.skipIf(!reachable)('ProjectRepository (진짜 MySQL)', () => {
  let prisma: PrismaService;
  let repo: ProjectRepository;

  beforeAll(() => {
    prisma = new PrismaService(
      new ConfigService<EnvironmentVariables, true>({ DATABASE_URL: url }),
    );
    repo = new ProjectRepository(prisma);
  });

  // 자식 행부터 지운다(외래 키). 복원한 실제 데이터는 접두사로 걸러서 건드리지 않는다.
  afterEach(async () => {
    const mine = { githubId: { startsWith: PREFIX } };
    await prisma.project.deleteMany({ where: { owner: mine } });
    await prisma.user.deleteMany({ where: mine });
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  async function createUser() {
    const id = randomUUID();
    return prisma.user.create({
      data: {
        githubId: `${PREFIX}${id}`,
        name: '시험 사용자',
        nickname: `${PREFIX}nick-${id}`,
        role: 'USER',
        createdAt: NOW,
        updatedAt: NOW,
      },
    });
  }

  const createProject = (
    ownerId: bigint,
    title: string,
    createdAt: Date,
    thumbnailUrl: string | null = null,
  ) =>
    prisma.project.create({
      data: {
        title,
        description: `${title} 설명`,
        thumbnailUrl,
        ownerId,
        createdAt,
        updatedAt: createdAt,
      },
    });

  it('최신순이고, 같은 시각이면 나중에 만든 것이 먼저다', async () => {
    const { userId } = await createUser();
    const a = await createProject(
      userId,
      '가',
      at(1),
      'https://img.test/a.png',
    );
    const b = await createProject(userId, '나', at(2));
    const c = await createProject(userId, '다', at(2));

    const list = await repo.findProjectPage({ page: 0, size: 3 });
    expect(list).toEqual([
      {
        id: Number(c.projectId),
        title: '다',
        description: '다 설명',
        thumbnailUrl: null,
      },
      {
        id: Number(b.projectId),
        title: '나',
        description: '나 설명',
        thumbnailUrl: null,
      },
      {
        id: Number(a.projectId),
        title: '가',
        description: '가 설명',
        thumbnailUrl: 'https://img.test/a.png',
      },
    ]);
  });

  it('쪽 번호와 크기만큼 건너뛰고 가져온다', async () => {
    const { userId } = await createUser();
    await createProject(userId, '가', at(1));
    await createProject(userId, '나', at(2));
    await createProject(userId, '다', at(3));

    const second = await repo.findProjectPage({ page: 1, size: 2 });
    expect(second[0]?.title).toBe('가');
  });
});
