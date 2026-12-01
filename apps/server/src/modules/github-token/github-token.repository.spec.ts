import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { kstWallClockNow } from '../../common/local-date-time.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import {
  databaseReachable as reachable,
  databaseUrl as url,
} from '../../../test/support/test-database.js';
import { GithubTokenRepository } from './github-token.repository.js';

// 진짜 MySQL로 하는 시험이다. "사용자당 한 행"(덮어쓰기)과 길이 한계는 가짜로는 증명할 수 없다.
// 시험이 만든 사용자의 githubId 접두사다. 다른 DB 시험의 접두사와 겹치지 않는다.
const PREFIX = 'gh_token_test_';

// 시험 사용자의 시각은 옛날이다. 쓰기가 채우는 시각(지금)과 구분하려는 것이다.
const OLD = new Date(Date.UTC(2020, 0, 1));

// 시험용 암호문 자리 값이다. 이 저장소는 값의 내용을 보지 않고 문자열로만 다룬다.
const cipher = (label: string) => `${label}-${randomUUID()}`;

describe.skipIf(!reachable)('GithubTokenRepository (진짜 MySQL)', () => {
  let prisma: PrismaService;
  let repo: GithubTokenRepository;

  beforeAll(() => {
    prisma = new PrismaService(
      new ConfigService<EnvironmentVariables, true>({ DATABASE_URL: url }),
    );
    repo = new GithubTokenRepository(prisma);
  });

  // 외래 키 때문에 토큰 행을 먼저 지우고 사용자를 지운다.
  afterEach(async () => {
    const mine = { githubId: { startsWith: PREFIX } };
    await prisma.githubOauthToken.deleteMany({ where: { user: mine } });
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
        createdAt: OLD,
        updatedAt: OLD,
      },
    });
  }

  const rowsOf = (userId: bigint) =>
    prisma.githubOauthToken.findMany({ where: { userId } });

  describe('upsert', () => {
    it('처음이면 행을 만들고 지금 시각을 채운다', async () => {
      const user = await createUser();

      await repo.upsert(user.githubId, 'first');

      const [row] = await rowsOf(user.userId);
      expect(row.encryptedAccessToken).toBe('first');
      // DB에는 서울 벽시계 값이 들어간다(kstWallClockNow). 같은 함수의 지금 값과 몇 초 안에서 같다.
      const now = kstWallClockNow().getTime();
      expect(Math.abs(row.createdAt.getTime() - now)).toBeLessThan(10_000);
      expect(row.updatedAt.getTime()).toBe(row.createdAt.getTime());
    });

    it('이미 있으면 새 행을 만들지 않고 값을 덮어쓴다(사용자당 하나)', async () => {
      const user = await createUser();
      await repo.upsert(user.githubId, 'first');
      const [created] = await rowsOf(user.userId);
      await new Promise((resolve) => setTimeout(resolve, 15));

      await repo.upsert(user.githubId, 'second');

      const rows = await rowsOf(user.userId);
      expect(rows).toHaveLength(1);
      expect(rows[0].githubOauthTokenId).toBe(created.githubOauthTokenId);
      expect(rows[0].encryptedAccessToken).toBe('second');
      // 만든 시각은 그대로이고 바뀐 시각만 앞으로 간다.
      expect(rows[0].createdAt.getTime()).toBe(created.createdAt.getTime());
      expect(rows[0].updatedAt.getTime()).toBeGreaterThan(
        created.updatedAt.getTime(),
      );
    });

    it('사용자마다 따로 저장한다', async () => {
      const a = await createUser();
      const b = await createUser();

      await repo.upsert(a.githubId, 'for-a');
      await repo.upsert(b.githubId, 'for-b');

      expect((await rowsOf(a.userId))[0].encryptedAccessToken).toBe('for-a');
      expect((await rowsOf(b.userId))[0].encryptedAccessToken).toBe('for-b');
    });

    it('사용자가 없으면 던지고 행을 만들지 않는다', async () => {
      const ghost = `${PREFIX}${randomUUID()}`;
      const before = await prisma.githubOauthToken.count();

      await expect(repo.upsert(ghost, 'orphan')).rejects.toThrow(
        '사용자를 찾을 수 없어',
      );

      expect(await prisma.githubOauthToken.count()).toBe(before);
    });

    // 토큰은 최대 2000자였고(옛 컬럼 길이) 암호화하면 Base64로 약 4/3배(+IV·태그)가 된다. 컬럼 길이(4096)에 담겨야 한다.
    it('2000자 토큰을 암호화한 길이(2704자)와 컬럼 한계(4096자)까지 저장된다', async () => {
      const user = await createUser();

      await repo.upsert(user.githubId, 'x'.repeat(2704));
      expect(await repo.findEncrypted(user.githubId)).toHaveLength(2704);

      await repo.upsert(user.githubId, 'y'.repeat(4096));
      expect(await repo.findEncrypted(user.githubId)).toHaveLength(4096);
    });

    it('컬럼 한계(4096자)를 넘으면 던지고 이전 값이 남는다', async () => {
      const user = await createUser();
      await repo.upsert(user.githubId, 'kept');

      await expect(
        repo.upsert(user.githubId, 'z'.repeat(4097)),
      ).rejects.toThrow();

      expect(await repo.findEncrypted(user.githubId)).toBe('kept');
    });
  });

  describe('findEncrypted', () => {
    it('저장한 값을 그대로 준다', async () => {
      const user = await createUser();
      const stored = cipher('abc');
      await repo.upsert(user.githubId, stored);

      expect(await repo.findEncrypted(user.githubId)).toBe(stored);
    });

    it('행이 없으면 null이다', async () => {
      const user = await createUser();

      expect(await repo.findEncrypted(user.githubId)).toBeNull();
    });

    it('사용자가 없어도 null이다', async () => {
      expect(await repo.findEncrypted(`${PREFIX}${randomUUID()}`)).toBeNull();
    });

    it('다른 사용자의 값을 주지 않는다', async () => {
      const a = await createUser();
      const b = await createUser();
      await repo.upsert(a.githubId, 'for-a');

      expect(await repo.findEncrypted(b.githubId)).toBeNull();
    });
  });
});
