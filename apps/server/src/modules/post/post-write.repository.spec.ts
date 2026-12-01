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
    // 답글이 달린 댓글은 답글부터 지운다(외래키). 답글이 없는 댓글을 지우기를 깊이만큼 되풀이한다.
    for (;;) {
      const leaves = await prisma.comment.findMany({
        where: { ...ofMine, replies: { none: {} } },
        select: { commentId: true },
      });
      if (leaves.length === 0) break;
      await prisma.comment.deleteMany({
        where: { commentId: { in: leaves.map((row) => row.commentId) } },
      });
    }
    await prisma.like.deleteMany({ where: ofMine });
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

  const later = () => new Promise((resolve) => setTimeout(resolve, 15));

  describe('findForWrite', () => {
    it('쓴 사람·제목·본문·커밋 메시지·저장소 이름·태그 이름(이은 순서)·시각을 주고, 글이 없으면 null이다', async () => {
      const user = await createUser();
      const base = tagBase();
      const saved = await repo.createPost(
        user.githubId,
        post({ content: '내용', tags: [`${base}-b`, `${base}-a`] }),
      );

      expect(await repo.findForWrite(saved.postId)).toEqual({
        authorGithubId: user.githubId,
        title: '제목',
        content: '내용',
        commitMessage: '첫 글',
        repositoryName: 'GamzaTechBlog',
        tagNames: [`${base}-b`, `${base}-a`],
        createdAt: saved.createdAt,
        updatedAt: saved.updatedAt,
      });
      expect(await repo.findForWrite(BigInt(2) ** BigInt(62))).toBeNull();
    });
  });

  describe('revisePost', () => {
    const revision = (
      overrides: Partial<Parameters<PostWriteRepository['revisePost']>[1]>,
    ) => ({
      title: '새 제목',
      content: '새 본문',
      touchUpdatedAt: true,
      tags: [],
      imageUrls: [],
      ...overrides,
    });

    it('태그를 다시 잇고 이미지 행을 바꾸고 제목·본문·바뀐 시각을 쓴다. 떨어진 태그는 남고 커밋 메시지는 그대로다', async () => {
      const user = await createUser();
      const base = tagBase();
      const saved = await repo.createPost(
        user.githubId,
        post({ tags: [`${base}-old`, `${base}-keep`] }),
      );
      await prisma.tag.create({
        data: { tagName: `${base}-Exist`, createdAt: OLD, updatedAt: OLD },
      });
      await repo.saveSyncedImages(saved.postId, null, [
        'https://x.test/old.png',
      ]);
      await later();

      const revised = await repo.revisePost(
        saved.postId,
        revision({
          tags: [`${base}-keep`, `${base}-exist`, `${base}-new`],
          imageUrls: ['https://x.test/b.png', 'https://x.test/a.png'],
        }),
      );

      // 있는 태그는 대소문자를 가리지 않고 찾아 그 이름으로 잇는다(글 작성과 같은 함수).
      const linked = [`${base}-keep`, `${base}-Exist`, `${base}-new`];
      expect(revised.tags).toEqual(linked);
      expect(await tagsOf(saved.postId)).toEqual(linked);
      const row = await prisma.post.findUniqueOrThrow({
        where: { postId: saved.postId },
      });
      expect(row).toMatchObject({
        title: '새 제목',
        content: '새 본문',
        commitMessage: '첫 글',
      });
      expect(row.updatedAt.getTime()).toBeGreaterThan(
        saved.createdAt.getTime(),
      );
      expect(row.updatedAt.getTime()).toBe(revised.updatedAt.getTime());
      expect(row.createdAt.getTime()).toBe(saved.createdAt.getTime());
      expect(await repo.findImageUrls(saved.postId)).toEqual([
        'https://x.test/b.png',
        'https://x.test/a.png',
      ]);
      // 옛 수정은 안 쓰는 태그를 지우지 않았다(개선 후보 54번).
      expect(
        await prisma.tag.findUnique({ where: { tagName: `${base}-old` } }),
      ).not.toBeNull();
    });

    it('touchUpdatedAt이 false면 바뀐 시각을 그대로 두고 그 값을 돌려준다', async () => {
      const user = await createUser();
      const saved = await repo.createPost(user.githubId, post());
      await later();

      const revised = await repo.revisePost(
        saved.postId,
        revision({ title: '제목', content: '본문', touchUpdatedAt: false }),
      );

      const row = await prisma.post.findUniqueOrThrow({
        where: { postId: saved.postId },
      });
      expect(row.updatedAt.getTime()).toBe(saved.updatedAt.getTime());
      expect(revised.updatedAt.getTime()).toBe(saved.updatedAt.getTime());
    });

    it('태그가 null이면 연결을 모두 끊는다', async () => {
      const user = await createUser();
      const saved = await repo.createPost(
        user.githubId,
        post({ tags: [`${tagBase()}-a`] }),
      );

      const revised = await repo.revisePost(
        saved.postId,
        revision({ tags: null }),
      );

      expect(revised.tags).toEqual([]);
      expect(await tagsOf(saved.postId)).toEqual([]);
    });

    // Prisma의 update는 undefined인 칸을 건너뛴다. 제목이 빠진 요청이 옛 서버처럼 실패하는지 본다.
    it('제목이 없으면(undefined) 던지고 태그 연결·이미지 행·본문을 모두 되돌린다', async () => {
      const user = await createUser();
      const base = tagBase();
      const saved = await repo.createPost(
        user.githubId,
        post({ tags: [`${base}-a`] }),
      );
      await repo.saveSyncedImages(saved.postId, null, ['https://x.test/a.png']);

      await expect(
        repo.revisePost(
          saved.postId,
          revision({
            title: undefined as unknown as string,
            content: '바뀐 본문',
            tags: [`${base}-b`],
            imageUrls: ['https://x.test/b.png'],
          }),
        ),
      ).rejects.toThrow('글 제목이 없습니다');

      expect(await tagsOf(saved.postId)).toEqual([`${base}-a`]);
      expect(await repo.findImageUrls(saved.postId)).toEqual([
        'https://x.test/a.png',
      ]);
      const row = await prisma.post.findUniqueOrThrow({
        where: { postId: saved.postId },
      });
      expect(row).toMatchObject({ title: '제목', content: '본문' });
      expect(row.updatedAt.getTime()).toBe(saved.updatedAt.getTime());
    });

    it('제목이 null이어도 같은 검사에 걸려 되돌린다', async () => {
      const user = await createUser();
      const saved = await repo.createPost(user.githubId, post());

      await expect(
        repo.revisePost(
          saved.postId,
          revision({ title: null as unknown as string }),
        ),
      ).rejects.toThrow('글 제목이 없습니다');

      const row = await prisma.post.findUniqueOrThrow({
        where: { postId: saved.postId },
      });
      expect(row.title).toBe('제목');
    });

    it('도중에 실패하면(100자 넘는 태그) 태그 연결·이미지 행·제목을 모두 되돌린다', async () => {
      const user = await createUser();
      const base = tagBase();
      const saved = await repo.createPost(
        user.githubId,
        post({ tags: [`${base}-a`] }),
      );
      await repo.saveSyncedImages(saved.postId, null, ['https://x.test/a.png']);

      await expect(
        repo.revisePost(
          saved.postId,
          revision({
            tags: [`${base}-b`, `${base}-${'x'.repeat(100)}`],
            imageUrls: ['https://x.test/b.png'],
          }),
        ),
      ).rejects.toThrow();

      expect(await tagsOf(saved.postId)).toEqual([`${base}-a`]);
      expect(await repo.findImageUrls(saved.postId)).toEqual([
        'https://x.test/a.png',
      ]);
      const row = await prisma.post.findUniqueOrThrow({
        where: { postId: saved.postId },
      });
      expect(row.title).toBe('제목');
      expect(
        await prisma.tag.findUnique({ where: { tagName: `${base}-b` } }),
      ).toBeNull();
    });
  });

  describe('deletePost', () => {
    // deletePost는 어느 글에도 이어지지 않은 태그를 DB 전체에서 지운다. 개발 DB의 실제 태그가 그런 상태로 있으면
    // 이 시험이 그 태그를 지워 버리므로, 시험 전용이 아닌 그런 태그가 하나라도 있으면 시험을 실패시키고 멈춘다.
    beforeEach(async () => {
      const realOrphans = await prisma.tag.count({
        where: {
          postTags: { none: {} },
          NOT: { tagName: { startsWith: TAG_PREFIX } },
        },
      });
      expect(
        realOrphans,
        '이어진 글이 없는 실제 태그가 있어 deletePost 시험을 멈춘다(시험이 지워 버린다)',
      ).toBe(0);
    });

    it('글과 딸린 행(커밋 기록·이미지 행·댓글과 답글·좋아요·태그 연결)을 지우고, 이어진 글이 없는 태그를 모두 지운다', async () => {
      const author = await createUser();
      const reader = await createUser();
      const base = tagBase();
      const [only, shared, stray] = ['only', 'shared', 'stray'].map(
        (name) => `${base}-${name}`,
      );
      const target = await repo.createPost(
        author.githubId,
        post({ tags: [only, shared] }),
      );
      const other = await repo.createPost(
        author.githubId,
        post({ tags: [shared] }),
      );
      // 전부터 어느 글에도 이어지지 않은 태그도 함께 지워진다(옛 deleteOrphanTags는 이 글의 태그만 보지 않는다).
      await prisma.tag.create({
        data: { tagName: stray, createdAt: OLD, updatedAt: OLD },
      });
      const { repositoryId } = await prisma.repository.findUniqueOrThrow({
        where: { userId: author.userId },
      });
      await repo.createCommitHistory(target.postId, repositoryId, null, 'sha');
      await repo.saveSyncedImages(target.postId, null, [
        'https://x.test/a.png',
      ]);
      const comment = (postId: bigint, parentCommentId: bigint | null = null) =>
        prisma.comment.create({
          data: {
            content: '댓글',
            postId,
            userId: reader.userId,
            parentCommentId,
            createdAt: OLD,
            updatedAt: OLD,
          },
        });
      // 댓글 → 답글 → 답글의 답글. 한 문장으로 지우면 부모가 자식보다 먼저 지워질 때 외래키에 막힌다.
      const top = await comment(target.postId);
      const reply = await comment(target.postId, top.commentId);
      await comment(target.postId, reply.commentId);
      // 다른 글에 달린 답글이라도 부모가 이 글의 댓글이면 함께 지운다(옛 Comment.replies의 cascade). 지금 API로는 만들 수 없는 행이다.
      const crossReply = await comment(other.postId, top.commentId);
      const otherComment = await comment(other.postId);
      await prisma.like.create({
        data: {
          postId: target.postId,
          userId: reader.userId,
          createdAt: OLD,
          updatedAt: OLD,
        },
      });

      await repo.deletePost(target.postId);

      const ofTarget = { where: { postId: target.postId } };
      expect(await prisma.post.count(ofTarget)).toBe(0);
      expect(await prisma.commitHistory.count(ofTarget)).toBe(0);
      expect(await prisma.postImage.count(ofTarget)).toBe(0);
      expect(await prisma.comment.count(ofTarget)).toBe(0);
      expect(await prisma.like.count(ofTarget)).toBe(0);
      expect(await prisma.postTag.count(ofTarget)).toBe(0);
      expect(
        await prisma.comment.count({
          where: { commentId: crossReply.commentId },
        }),
      ).toBe(0);
      expect(
        await prisma.comment.count({
          where: { commentId: otherComment.commentId },
        }),
      ).toBe(1);
      const tagsLeft = await prisma.tag.findMany({
        where: { tagName: { startsWith: base } },
        select: { tagName: true },
      });
      expect(tagsLeft.map((tag) => tag.tagName)).toEqual([shared]);
      expect(await tagsOf(other.postId)).toEqual([shared]);
      expect(
        await prisma.repository.count({ where: { userId: author.userId } }),
      ).toBe(1);
    });

    it('딸린 행이 없는 글도 지운다', async () => {
      const user = await createUser();
      const saved = await repo.createPost(user.githubId, post({ tags: null }));

      await repo.deletePost(saved.postId);

      expect(await prisma.post.count({ where: { postId: saved.postId } })).toBe(
        0,
      );
    });
  });
});
