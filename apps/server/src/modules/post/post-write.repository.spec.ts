import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { kstWallClockNow } from '../../common/local-date-time.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import {
  databaseReachable as reachable,
  databaseUrl as url,
} from '../../../test/support/test-database.js';
import { type NewPost, PostWriteRepository } from './post-write.repository.js';

// 진짜 MySQL로 하는 시험이다. 트랜잭션 되돌리기, 태그 찾기의 정렬 규칙(대소문자 무시), 행 개수는 가짜로는 증명할 수 없다.
// 시험이 만든 사용자의 githubId 접두사다. 다른 DB 시험의 접두사(post_test_, g_test_, gh_token_test_ 등)와 겹치지 않는다.
const PREFIX = 'post_write_test_';
const TAG_PREFIX = 'pw-tag-';
const OLD = new Date(Date.UTC(2020, 0, 1));

describe.skipIf(!reachable)('PostWriteRepository (진짜 MySQL)', () => {
  let prisma: PrismaService;
  let repo: PostWriteRepository;

  beforeAll(() => {
    prisma = new PrismaService(
      new ConfigService<EnvironmentVariables, true>({ DATABASE_URL: url }),
    );
    repo = new PostWriteRepository(prisma);
  });

  // 자식 행부터 지운다(외래 키). 복원한 실제 데이터는 접두사로 걸러서 건드리지 않는다.
  afterEach(async () => {
    const mine = { githubId: { startsWith: PREFIX } };
    const ofMine = { post: { user: mine } };
    await prisma.commitHistory.deleteMany({ where: ofMine });
    await prisma.postImage.deleteMany({ where: ofMine });
    await prisma.postTag.deleteMany({ where: ofMine });
    await prisma.post.deleteMany({ where: { user: mine } });
    await prisma.tag.deleteMany({
      where: { tagName: { startsWith: TAG_PREFIX } },
    });
    await prisma.repository.deleteMany({ where: { user: mine } });
    await prisma.user.deleteMany({ where: mine });
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  // 시험마다 새 값을 쓴다. 서로 겹치지 않고 개발용 DB의 실제 태그와도 겹치지 않는다.
  const tagBase = () => `${TAG_PREFIX}${randomUUID()}`;

  async function createUser() {
    const id = randomUUID();
    return prisma.user.create({
      data: {
        githubId: `${PREFIX}${id}`,
        name: '시험 사용자',
        nickname: `pw-nick-${id}`,
        role: 'USER',
        createdAt: OLD,
        updatedAt: OLD,
      },
    });
  }

  const post = (overrides: Partial<NewPost> = {}): NewPost => ({
    title: '제목',
    content: '본문',
    commitMessage: '첫 글',
    tags: [],
    ...overrides,
  });

  const tagsOf = async (postId: bigint) =>
    (
      await prisma.postTag.findMany({
        where: { postId },
        orderBy: { postTagId: 'asc' },
        select: { tag: { select: { tagName: true } } },
      })
    ).map((row) => row.tag.tagName);

  describe('createPost', () => {
    it('저장소 행이 없으면 옛 모양으로 만들고, 글을 저장하고, 태그를 순서대로 잇는다', async () => {
      const user = await createUser();
      const base = tagBase();

      const saved = await repo.createPost(
        user.githubId,
        post({ tags: [`${base}-b`, `${base}-a`] }),
      );

      const repository = await prisma.repository.findUniqueOrThrow({
        where: { userId: user.userId },
      });
      expect(repository.name).toBe('GamzaTechBlog');
      // 주인 자리에 githubId(g_<숫자>)가 들어가는 옛 모양 그대로다.
      expect(repository.githubUrl).toBe(
        `https://github.com/${user.githubId}/GamzaTechBlog`,
      );
      const row = await prisma.post.findUniqueOrThrow({
        where: { postId: saved.postId },
      });
      expect(row).toMatchObject({
        title: '제목',
        content: '본문',
        commitMessage: '첫 글',
        userId: user.userId,
        repositoryId: repository.repositoryId,
      });
      expect(await tagsOf(saved.postId)).toEqual([`${base}-b`, `${base}-a`]);
      expect(saved).toMatchObject({
        repositoryName: 'GamzaTechBlog',
        tags: [`${base}-b`, `${base}-a`],
      });
      // DB에는 서울 벽시계 값이 들어간다. 만든 시각과 바뀐 시각이 같다.
      expect(
        Math.abs(saved.createdAt.getTime() - kstWallClockNow().getTime()),
      ).toBeLessThan(10_000);
      expect(saved.updatedAt.getTime()).toBe(saved.createdAt.getTime());
      expect(row.createdAt.getTime()).toBe(saved.createdAt.getTime());
    });

    it('저장소 행이 있으면 새로 만들지 않고 그 행과 이름을 쓴다', async () => {
      const user = await createUser();
      const existing = await prisma.repository.create({
        data: {
          name: 'old-name',
          userId: user.userId,
          createdAt: OLD,
          updatedAt: OLD,
        },
      });

      const saved = await repo.createPost(user.githubId, post());

      expect(
        await prisma.repository.count({ where: { userId: user.userId } }),
      ).toBe(1);
      expect(saved.repositoryName).toBe('old-name');
      const row = await prisma.post.findUniqueOrThrow({
        where: { postId: saved.postId },
      });
      expect(row.repositoryId).toBe(existing.repositoryId);
    });

    it('같은 태그 글자는 한 번만 잇고, 있는 태그는 다시 만들지 않는다', async () => {
      const user = await createUser();
      const base = tagBase();
      await prisma.tag.create({
        data: { tagName: `${base}-old`, createdAt: OLD, updatedAt: OLD },
      });

      const saved = await repo.createPost(
        user.githubId,
        post({ tags: [`${base}-new`, `${base}-old`, `${base}-new`] }),
      );

      expect(await tagsOf(saved.postId)).toEqual([
        `${base}-new`,
        `${base}-old`,
      ]);
      expect(
        await prisma.tag.count({ where: { tagName: { startsWith: base } } }),
      ).toBe(2);
    });

    // DB의 정렬 규칙(utf8mb4_0900_ai_ci)이 대소문자를 가리지 않아서, 소문자로 적어도 있는 태그를 찾는다(옛 JPA 쿼리도 같은 DB였다).
    it('태그 찾기는 대소문자를 가리지 않고, 응답과 연결은 찾은 태그의 이름이다', async () => {
      const user = await createUser();
      const base = tagBase();
      await prisma.tag.create({
        data: { tagName: `${base}-Spring`, createdAt: OLD, updatedAt: OLD },
      });

      const saved = await repo.createPost(
        user.githubId,
        post({ tags: [`${base}-spring`] }),
      );

      expect(saved.tags).toEqual([`${base}-Spring`]);
      expect(
        await prisma.tag.count({ where: { tagName: { startsWith: base } } }),
      ).toBe(1);
    });

    // Java의 distinct는 대소문자를 가린다. 둘 다 남은 뒤 DB 찾기가 같은 태그를 찾아서 같은 태그가 두 번 이어진다(옛 동작).
    it('대소문자만 다른 두 태그는 같은 태그를 두 번 잇는다', async () => {
      const user = await createUser();
      const base = tagBase();

      const saved = await repo.createPost(
        user.githubId,
        post({ tags: [`${base}-Y`, `${base}-y`] }),
      );

      expect(saved.tags).toEqual([`${base}-Y`, `${base}-Y`]);
      expect(await tagsOf(saved.postId)).toEqual([`${base}-Y`, `${base}-Y`]);
      expect(
        await prisma.tag.count({ where: { tagName: { startsWith: base } } }),
      ).toBe(1);
    });

    it('태그가 null이거나 빈 목록이면 잇지 않는다', async () => {
      const user = await createUser();

      const a = await repo.createPost(user.githubId, post({ tags: null }));
      const b = await repo.createPost(user.githubId, post({ tags: [] }));

      expect(a.tags).toEqual([]);
      expect(b.tags).toEqual([]);
      expect(await tagsOf(a.postId)).toEqual([]);
    });

    it('커밋 메시지가 없으면 null로 저장한다', async () => {
      const user = await createUser();

      const saved = await repo.createPost(
        user.githubId,
        post({ commitMessage: null }),
      );

      const row = await prisma.post.findUniqueOrThrow({
        where: { postId: saved.postId },
      });
      expect(row.commitMessage).toBeNull();
    });

    // 태그 이름은 100자까지다. 넘으면 DB가 거부하고, 앞에서 만든 저장소 행·글·태그가 모두 되돌려진다.
    it('도중에 실패하면 저장소 행·글·태그를 모두 되돌린다', async () => {
      const user = await createUser();
      const base = tagBase();

      await expect(
        repo.createPost(
          user.githubId,
          post({ tags: [`${base}-ok`, `${base}${'x'.repeat(100)}`] }),
        ),
      ).rejects.toThrow();

      expect(
        await prisma.repository.count({ where: { userId: user.userId } }),
      ).toBe(0);
      expect(await prisma.post.count({ where: { userId: user.userId } })).toBe(
        0,
      );
      expect(
        await prisma.tag.count({ where: { tagName: { startsWith: base } } }),
      ).toBe(0);
    });

    // 요청 본문은 검사하지 않는다. 제목이 없으면 DB 쪽(Prisma)이 거부하고 아무것도 남지 않는다.
    it('제목이 없으면 던지고 아무것도 남기지 않는다', async () => {
      const user = await createUser();

      await expect(
        repo.createPost(
          user.githubId,
          post({ title: null as unknown as string }),
        ),
      ).rejects.toThrow();

      expect(await prisma.post.count({ where: { userId: user.userId } })).toBe(
        0,
      );
      expect(
        await prisma.repository.count({ where: { userId: user.userId } }),
      ).toBe(0);
    });
  });

  describe('백그라운드 처리가 쓰는 것', () => {
    async function savedPost(content = '본문') {
      const user = await createUser();
      const saved = await repo.createPost(user.githubId, post({ content }));
      return { user, ...saved };
    }

    it('findForSync는 본문·제목·저장소·닉네임을 주고, 글이 없으면 null이다', async () => {
      const { user, postId } = await savedPost('내용');
      const row = await prisma.post.findUniqueOrThrow({ where: { postId } });

      expect(await repo.findForSync(postId)).toEqual({
        content: '내용',
        title: '제목',
        repositoryId: row.repositoryId,
        nickname: user.nickname,
      });
      expect(await repo.findForSync(BigInt(2) ** BigInt(62))).toBeNull();
    });

    it('saveSyncedImages는 바뀐 본문을 쓰고 바뀐 시각을 옮기며, 이미지 행을 중복까지 그대로 바꿔 넣는다', async () => {
      const { postId, createdAt } = await savedPost();
      await repo.saveSyncedImages(postId, null, ['https://x.test/old.png']);
      await new Promise((resolve) => setTimeout(resolve, 15));

      await repo.saveSyncedImages(postId, '새 본문', [
        'https://x.test/b.png',
        'https://x.test/a.png',
        'https://x.test/b.png',
        'https://x.test/c.png',
      ]);

      const row = await prisma.post.findUniqueOrThrow({ where: { postId } });
      expect(row.content).toBe('새 본문');
      expect(row.updatedAt.getTime()).toBeGreaterThan(createdAt.getTime());
      expect(row.createdAt.getTime()).toBe(createdAt.getTime());
      expect(await repo.findImageUrls(postId)).toEqual([
        'https://x.test/b.png',
        'https://x.test/a.png',
        'https://x.test/b.png',
        'https://x.test/c.png',
      ]);
    });

    it('본문이 그대로면(null) 글도 바뀐 시각도 건드리지 않는다', async () => {
      const { postId, updatedAt } = await savedPost('그대로');
      await new Promise((resolve) => setTimeout(resolve, 15));

      await repo.saveSyncedImages(postId, null, []);

      const row = await prisma.post.findUniqueOrThrow({ where: { postId } });
      expect(row.content).toBe('그대로');
      expect(row.updatedAt.getTime()).toBe(updatedAt.getTime());
      expect(await repo.findImageUrls(postId)).toEqual([]);
    });

    // 이미지 주소 칸은 2048자다. 본문에 직접 넣은 긴 data 이미지는 들어가지 못하고, 본문 고치기도 함께 되돌려진다.
    it('이미지 주소가 칸보다 길면 던지고 본문도 되돌린다', async () => {
      const { postId } = await savedPost('원래');

      await expect(
        repo.saveSyncedImages(postId, '바뀜', [
          `data:image/png;base64,${'A'.repeat(2100)}`,
        ]),
      ).rejects.toThrow();

      const row = await prisma.post.findUniqueOrThrow({ where: { postId } });
      expect(row.content).toBe('원래');
      expect(await repo.findImageUrls(postId)).toEqual([]);
    });

    it('createCommitHistory는 글·저장소·요청의 메시지·커밋 sha를 남긴다', async () => {
      const { postId } = await savedPost();
      const row = await prisma.post.findUniqueOrThrow({ where: { postId } });

      await repo.createCommitHistory(
        postId,
        row.repositoryId,
        '첫 글',
        'abc123',
      );

      const history = await prisma.commitHistory.findMany({
        where: { postId },
      });
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({
        repositoryId: row.repositoryId,
        commitMessage: '첫 글',
        commitSha: 'abc123',
      });
    });
  });
});
