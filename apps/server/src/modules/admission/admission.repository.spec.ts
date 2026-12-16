import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import {
  databaseReachable as reachable,
  databaseUrl as url,
} from '../../../test/support/test-database.js';
import { AdmissionRepository } from './admission.repository.js';

// 진짜 MySQL로 하는 시험이다. 시험 행의 정규화 이름은 이 접두사로 시작하고, 끝나면 그것만 지운다.
// 복원한 실제 합격 결과(개인정보)는 읽지도 지우지도 않는다.
const PREFIX = 'admission_test_';
const NOW = new Date(Date.UTC(2099, 0, 1));

describe.skipIf(!reachable)('AdmissionRepository (진짜 MySQL)', () => {
  let prisma: PrismaService;
  let repo: AdmissionRepository;

  beforeAll(() => {
    prisma = new PrismaService(
      new ConfigService<EnvironmentVariables, true>({ DATABASE_URL: url }),
    );
    repo = new AdmissionRepository(prisma);
  });

  afterEach(async () => {
    await prisma.admissionResult.deleteMany({
      where: { nameNormalized: { startsWith: PREFIX } },
    });
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  it('정규화 이름과 번호가 모두 같아야 찾는다', async () => {
    const name = `${PREFIX}${randomUUID()}`;
    await prisma.admissionResult.create({
      data: {
        name,
        nameNormalized: name,
        phoneDigits: '01099998888',
        status: 'FAIL',
        createdAt: NOW,
        updatedAt: NOW,
      },
    });

    expect(await repo.findStatus(name, '01099998888')).toBe('FAIL');
    expect(await repo.findStatus(name, '01099998887')).toBeNull();
    expect(await repo.findStatus(`${name}x`, '01099998888')).toBeNull();
  });
});
