import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { kstWallClockNow } from '../../common/local-date-time.js';
import type { Prisma } from '../../infra/prisma/generated/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import {
  databaseReachable as reachable,
  databaseUrl as url,
} from '../../../test/support/test-database.js';
import type { ProfileFields } from './dto/profile-request.js';
import { UserWriteRepository } from './user-write.repository.js';

// 진짜 MySQL로 하는 시험이다. 이메일 유일 제약(중복 → 롤백), updated_at 채우기, 학번 비교는 가짜로는 증명할 수 없다.
// 시험이 만든 사용자의 githubId 접두사다. 이메일과 학번에도 붙여서 복원한 실제 회원의 값과 겹칠 수 없게 한다.
const PREFIX = 'user_w_test_';
// 탈퇴 시험이 만드는 태그의 접두사다. 탈퇴는 어느 글에도 이어지지 않은 태그를 DB 전체에서 지우므로, 시험 태그와 실제 태그를 이름으로 가른다.
const TAG_PREFIX = 'uw-tag-';

// 시험 사용자의 시각은 옛날이다. 쓰기가 채우는 updated_at(지금)과 구분하려는 것이다.
const OLD = new Date(Date.UTC(2020, 0, 1));

const FIELDS: ProfileFields = {
  email: `${PREFIX}new@example.test`,
  studentNumber: `${PREFIX}s-new`,
  gamjaBatch: 9,
  position: 'BACKEND',
};

describe.skipIf(!reachable)('UserWriteRepository (진짜 MySQL)', () => {
  let prisma: PrismaService;
  let repo: UserWriteRepository;

  beforeAll(() => {
    prisma = new PrismaService(
      new ConfigService<EnvironmentVariables, true>({ DATABASE_URL: url }),
    );
    repo = new UserWriteRepository(prisma);
  });

  // 자식 행부터 지운다(외래키). 복원한 실제 데이터는 접두사로 걸러서 건드리지 않는다.
  afterEach(async () => {
    const mine = { githubId: { startsWith: PREFIX } };
    const ofMine = { post: { user: mine } };
    await prisma.commitHistory.deleteMany({ where: ofMine });
    await prisma.postImage.deleteMany({ where: ofMine });
    // 답글이 달린 댓글은 답글부터 지운다(외래키). 답글이 없는 댓글 지우기를 깊이만큼 되풀이한다.
    for (;;) {
      const leaves = await prisma.comment.findMany({
        where: { OR: [ofMine, { user: mine }], replies: { none: {} } },
        select: { commentId: true },
      });
      if (leaves.length === 0) break;
      await prisma.comment.deleteMany({
        where: { commentId: { in: leaves.map((row) => row.commentId) } },
      });
    }
    await prisma.like.deleteMany({ where: { OR: [ofMine, { user: mine }] } });
    await prisma.postTag.deleteMany({ where: ofMine });
    await prisma.post.deleteMany({ where: { user: mine } });
    await prisma.tag.deleteMany({
      where: { tagName: { startsWith: TAG_PREFIX } },
    });
    await prisma.project.deleteMany({ where: { owner: mine } });
    await prisma.profileImage.deleteMany({ where: { user: mine } });
    await prisma.githubOauthToken.deleteMany({ where: { user: mine } });
    await prisma.introduction.deleteMany({ where: { user: mine } });
    await prisma.repository.deleteMany({ where: { user: mine } });
    await prisma.user.deleteMany({ where: mine });
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  async function createUser(
    data: Partial<Prisma.UserUncheckedCreateInput> = {},
  ) {
    const id = randomUUID();
    return prisma.user.create({
      data: {
        githubId: `${PREFIX}${id}`,
        name: '시험 사용자',
        nickname: `${PREFIX}nick-${id}`,
        email: `${PREFIX}${id}@example.test`,
        role: 'PRE_REGISTER',
        createdAt: OLD,
        updatedAt: OLD,
        ...data,
      },
    });
  }

  const reload = (githubId: string) =>
    prisma.user.findUniqueOrThrow({ where: { githubId } });

  // "방금"이다: 시험이 도는 동안(몇 초) 안에 쓴 시각인지 본다. kstWallClockNow는 서울 벽시계 값이다.
  const isJustNow = (written: Date) =>
    Math.abs(written.getTime() - kstWallClockNow().getTime()) < 60_000;

  describe('existsByStudentNumber', () => {
    it('같은 학번이 있으면 true, 없으면 false다', async () => {
      await createUser({ studentNumber: `${PREFIX}s-1` });
      expect(await repo.existsByStudentNumber(`${PREFIX}s-1`)).toBe(true);
      expect(await repo.existsByStudentNumber(`${PREFIX}s-2`)).toBe(false);
    });
  });

  describe('completeProfile', () => {
    it('네 칸을 덮어쓰고 role을 PENDING으로 바꾸고 updated_at을 채운다', async () => {
      const user = await createUser();
      const result = await repo.completeProfile(user.githubId, FIELDS);

      expect(result.status).toBe('UPDATED');
      const saved = await reload(user.githubId);
      expect(saved).toMatchObject({
        email: FIELDS.email,
        studentNumber: FIELDS.studentNumber,
        gamjaBatch: 9,
        position: 'BACKEND',
        role: 'PENDING',
      });
      expect(saved.createdAt).toEqual(OLD);
      expect(isJustNow(saved.updatedAt)).toBe(true);
    });

    it('응답은 새 값과 수정 전 updatedAt이다 [추정: 옛 JPA는 flush 전에 응답을 만들었다]', async () => {
      const user = await createUser({ nickname: `${PREFIX}nick-fixed` });
      const result = await repo.completeProfile(user.githubId, FIELDS);
      if (result.status !== 'UPDATED') expect.unreachable();

      expect(result.profile).toEqual({
        githubId: user.githubId,
        nickname: `${PREFIX}nick-fixed`,
        name: '시험 사용자',
        email: FIELDS.email,
        profileImageUrl: null,
        position: 'BACKEND',
        role: 'PENDING',
        studentNumber: FIELDS.studentNumber,
        gamjaBatch: 9,
        createdAt: OLD,
        updatedAt: OLD,
      });
    });

    it('이메일이 없으면 있던 이메일도 비운다(옛 MapStruct 기본 동작)', async () => {
      const user = await createUser();
      const result = await repo.completeProfile(user.githubId, {
        ...FIELDS,
        email: null,
      });

      expect(result.status).toBe('UPDATED');
      expect((await reload(user.githubId)).email).toBeNull();
    });

    it('프로필 이미지가 있으면 그 주소를 싣는다', async () => {
      const user = await createUser();
      await prisma.profileImage.create({
        data: {
          profileImageUrl: 'https://example.test/me.png',
          userId: user.userId,
          createdAt: OLD,
          updatedAt: OLD,
        },
      });
      const result = await repo.completeProfile(user.githubId, FIELDS);
      if (result.status !== 'UPDATED') expect.unreachable();

      expect(result.profile.profileImageUrl).toBe(
        'https://example.test/me.png',
      );
    });

    it('사용자가 없으면 USER_NOT_FOUND다', async () => {
      expect(await repo.completeProfile(`${PREFIX}none`, FIELDS)).toEqual({
        status: 'USER_NOT_FOUND',
      });
    });

    // 가드는 토큰의 role만 본다. 옛 PRE_REGISTER 토큰으로 다시 불러도 승인이 취소되면 안 된다.
    it.each(['PENDING', 'USER', 'ADMIN'] as const)(
      '이미 %s이면 NOT_PRE_REGISTER이고 아무것도 바뀌지 않는다',
      async (role) => {
        const user = await createUser({ role });
        expect(await repo.completeProfile(user.githubId, FIELDS)).toEqual({
          status: 'NOT_PRE_REGISTER',
        });
        expect(await reload(user.githubId)).toEqual(user);
      },
    );

    it('이메일이 다른 사용자와 겹치면 유일 제약에 걸려 실패하고 아무것도 바뀌지 않는다', async () => {
      const taken = await createUser();
      const user = await createUser();

      await expect(
        repo.completeProfile(user.githubId, { ...FIELDS, email: taken.email }),
      ).rejects.toMatchObject({ code: 'P2002' });

      expect(await reload(user.githubId)).toMatchObject({
        role: 'PRE_REGISTER',
        email: user.email,
        studentNumber: null,
      });
    });
  });

  describe('updateProfile', () => {
    it('네 칸을 덮어쓰되 role은 그대로 두고 updated_at을 채운다', async () => {
      const user = await createUser({
        role: 'ADMIN',
        studentNumber: `${PREFIX}s-old`,
        gamjaBatch: 1,
        position: 'DESIGNER',
      });
      const result = await repo.updateProfile(user.githubId, FIELDS);

      expect(result.status).toBe('UPDATED');
      const saved = await reload(user.githubId);
      expect(saved).toMatchObject({
        email: FIELDS.email,
        studentNumber: FIELDS.studentNumber,
        gamjaBatch: 9,
        position: 'BACKEND',
        role: 'ADMIN',
      });
      expect(isJustNow(saved.updatedAt)).toBe(true);
    });

    it('응답은 새 값과 수정 전 updatedAt이다', async () => {
      const user = await createUser({ role: 'USER' });
      const result = await repo.updateProfile(user.githubId, FIELDS);
      if (result.status !== 'UPDATED') expect.unreachable();

      expect(result.profile).toMatchObject({
        email: FIELDS.email,
        role: 'USER',
        updatedAt: OLD,
      });
    });

    it('학번이 다른 사용자와 같아도 막지 않는다(옛 코드는 수정에서 학번 중복을 검사하지 않는다)', async () => {
      await createUser({ studentNumber: FIELDS.studentNumber });
      const user = await createUser({ role: 'USER' });

      expect((await repo.updateProfile(user.githubId, FIELDS)).status).toBe(
        'UPDATED',
      );
    });

    it('사용자가 없으면 USER_NOT_FOUND이고, 이메일이 겹치면 실패한다', async () => {
      expect(await repo.updateProfile(`${PREFIX}none`, FIELDS)).toEqual({
        status: 'USER_NOT_FOUND',
      });
      const taken = await createUser();
      const user = await createUser({ role: 'USER' });
      await expect(
        repo.updateProfile(user.githubId, { ...FIELDS, email: taken.email }),
      ).rejects.toMatchObject({ code: 'P2002' });
    });
  });

  describe('approve', () => {
    it('PENDING이면 USER로 바꾸고 updated_at을 채운다', async () => {
      const user = await createUser({ role: 'PENDING' });

      expect(await repo.approve(user.userId)).toEqual({ status: 'APPROVED' });

      const saved = await reload(user.githubId);
      expect(saved.role).toBe('USER');
      expect(isJustNow(saved.updatedAt)).toBe(true);
    });

    it.each(['USER', 'ADMIN', 'PRE_REGISTER'] as const)(
      'PENDING이 아니면(%s) 바꾸지 않는다',
      async (role) => {
        const user = await createUser({ role });

        expect(await repo.approve(user.userId)).toEqual({
          status: 'NOT_PENDING',
        });

        expect(await reload(user.githubId)).toMatchObject({
          role,
          updatedAt: OLD,
        });
      },
    );

    it('없는 사용자는 USER_NOT_FOUND다', async () => {
      expect(await repo.approve(999_999_999_999n)).toEqual({
        status: 'USER_NOT_FOUND',
      });
    });
  });

  const row = { createdAt: OLD, updatedAt: OLD };
  const tagName = (name: string) => `${TAG_PREFIX}${randomUUID()}-${name}`;

  // 탈퇴 시험의 한 벌이다. 탈퇴할 사람(leaver)과 남는 사람(stayer)이 서로의 글에 댓글·답글·좋아요를 남긴다.
  // 답글의 부모가 다른 사람의 글에 있는 경우와, 부모 댓글이 탈퇴할 사람 것이면서 자식이기도 한 경우를 섞었다.
  async function setUpWithdrawal() {
    const leaver = await createUser();
    const stayer = await createUser();
    const repositoryOf = (userId: bigint) =>
      prisma.repository.create({
        data: { name: 'GamzaTechBlog', userId, ...row },
      });
    const [leaverRepo, stayerRepo] = [
      await repositoryOf(leaver.userId),
      await repositoryOf(stayer.userId),
    ];
    const postOf = (userId: bigint, repositoryId: bigint, title: string) =>
      prisma.post.create({
        data: { title, content: '본문', userId, repositoryId, ...row },
      });
    const p1 = await postOf(leaver.userId, leaverRepo.repositoryId, '글1');
    const p2 = await postOf(leaver.userId, leaverRepo.repositoryId, '글2');
    const sp = await postOf(stayer.userId, stayerRepo.repositoryId, '남는 글');

    const imagesOf = (postId: bigint, urls: string[]) =>
      prisma.postImage.createMany({
        data: urls.map((imageUrl) => ({ postId, imageUrl, ...row })),
      });
    await imagesOf(p1.postId, ['https://x.test/a.png', 'https://x.test/b.png']);
    await imagesOf(p2.postId, ['https://x.test/c.png']);
    await imagesOf(sp.postId, ['https://x.test/stayer.png']);

    const tag = (name: string) =>
      prisma.tag.create({ data: { tagName: tagName(name), ...row } });
    const [shared, only, stray] = [
      await tag('shared'),
      await tag('only'),
      await tag('stray'),
    ];
    const link = (postId: bigint, tagId: bigint) =>
      prisma.postTag.create({ data: { postId, tagId, ...row } });
    await link(p1.postId, shared.tagId);
    await link(p1.postId, only.tagId);
    await link(sp.postId, shared.tagId);

    const commentOf = (
      userId: bigint,
      postId: bigint,
      parentCommentId: bigint | null = null,
    ) =>
      prisma.comment.create({
        data: { content: '댓글', userId, postId, parentCommentId, ...row },
      });
    // 탈퇴할 사람의 글 위: 남는 사람의 댓글 → 탈퇴할 사람의 답글 → 남는 사람의 답글
    const c1 = await commentOf(stayer.userId, p1.postId);
    const c2 = await commentOf(leaver.userId, p1.postId, c1.commentId);
    await commentOf(stayer.userId, p1.postId, c2.commentId);
    // 남는 사람의 글 위: 탈퇴할 사람의 댓글 → 남는 사람의 답글 → 탈퇴할 사람의 답글
    const c4 = await commentOf(leaver.userId, sp.postId);
    const c5 = await commentOf(stayer.userId, sp.postId, c4.commentId);
    await commentOf(leaver.userId, sp.postId, c5.commentId);
    // 남는 사람이 자기 글에 쓴 댓글은 탈퇴와 상관없이 남는다.
    const keptComment = await commentOf(stayer.userId, sp.postId);

    const likeOf = (userId: bigint, postId: bigint) =>
      prisma.like.create({ data: { userId, postId, ...row } });
    await likeOf(leaver.userId, sp.postId);
    await likeOf(stayer.userId, p1.postId);
    const keptLike = await likeOf(stayer.userId, sp.postId);

    await prisma.project.create({
      data: {
        title: '프로젝트',
        description: '설명',
        ownerId: leaver.userId,
        ...row,
      },
    });
    await prisma.profileImage.create({
      data: {
        profileImageUrl: 'https://x.test/profile.png',
        userId: leaver.userId,
        ...row,
      },
    });
    await prisma.githubOauthToken.create({
      data: { encryptedAccessToken: 'x', userId: leaver.userId, ...row },
    });
    await prisma.commitHistory.create({
      data: {
        commitSha: 'sha',
        postId: p1.postId,
        repositoryId: leaverRepo.repositoryId,
        ...row,
      },
    });
    return { leaver, stayer, sp, keptComment, keptLike, shared, only, stray };
  }

  // 한쪽(시험이 만든 행, 또는 복원한 실제 행)의 표별 행 개수다. 탈퇴가 조건 없이 표를 지우는 사고를 잡는다
  // (Prisma는 where의 undefined 조건을 건너뛴다). 실제 행은 시험 접두사가 없는 쪽이다.
  async function rowCounts(owner: 'test' | 'real') {
    const test = owner === 'test';
    const user = {
      githubId: test ? { startsWith: PREFIX } : { not: { startsWith: PREFIX } },
    };
    const ofPost = { post: { user } };
    return {
      users: await prisma.user.count({ where: user }),
      posts: await prisma.post.count({ where: { user } }),
      postImages: await prisma.postImage.count({ where: ofPost }),
      comments: await prisma.comment.count({ where: ofPost }),
      likes: await prisma.like.count({ where: ofPost }),
      postTags: await prisma.postTag.count({ where: ofPost }),
      tags: await prisma.tag.count({
        where: {
          tagName: test
            ? { startsWith: TAG_PREFIX }
            : { not: { startsWith: TAG_PREFIX } },
        },
      }),
      projects: await prisma.project.count({ where: { owner: user } }),
      profileImages: await prisma.profileImage.count({ where: { user } }),
      tokens: await prisma.githubOauthToken.count({ where: { user } }),
      repositories: await prisma.repository.count({ where: { user } }),
      commitHistories: await prisma.commitHistory.count({ where: ofPost }),
      introductions: await prisma.introduction.count({ where: { user } }),
    };
  }

  describe('findForWithdraw', () => {
    it('없는 사용자는 null이다', async () => {
      expect(await repo.findForWithdraw(`${PREFIX}none`)).toBeNull();
    });

    it('사용자 번호, 그 사람 글의 이미지 주소(저장한 순서), 프로필 이미지 주소를 준다. 남의 글 이미지는 넣지 않는다', async () => {
      const { leaver } = await setUpWithdrawal();

      expect(await repo.findForWithdraw(leaver.githubId)).toEqual({
        userId: leaver.userId,
        postImageUrls: [
          'https://x.test/a.png',
          'https://x.test/b.png',
          'https://x.test/c.png',
        ],
        profileImageUrl: 'https://x.test/profile.png',
      });
    });

    it('글도 프로필 이미지도 없으면 빈 목록과 null이다', async () => {
      const user = await createUser();

      expect(await repo.findForWithdraw(user.githubId)).toEqual({
        userId: user.userId,
        postImageUrls: [],
        profileImageUrl: null,
      });
    });
  });

  describe('withdraw', () => {
    // withdraw는 어느 글에도 이어지지 않은 태그를 DB 전체에서 지운다. 개발 DB의 실제 태그가 그런 상태로 있으면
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
        '이어진 글이 없는 실제 태그가 있어 withdraw 시험을 멈춘다(시험이 지워 버린다)',
      ).toBe(0);
    });

    it('사용자와 딸린 행을 모두 지우고, 남는 사람의 행과 복원한 실제 행은 그대로 둔다', async () => {
      const set = await setUpWithdrawal();
      const realBefore = await rowCounts('real');

      await repo.withdraw(set.leaver.userId);

      expect(await rowCounts('real')).toEqual(realBefore);
      // 탈퇴한 사람의 것은 모두 사라지고, 남는 사람의 사용자·글·이미지·댓글 하나·좋아요 하나만 남는다.
      expect(await rowCounts('test')).toEqual({
        users: 1,
        posts: 1,
        postImages: 1,
        comments: 1,
        likes: 1,
        postTags: 1,
        // 남는 글에 이어진 태그만 남는다. 글에 이어진 적 없는 태그와 탈퇴한 사람의 글에만 이어진 태그는 지워진다.
        tags: 1,
        projects: 0,
        profileImages: 0,
        tokens: 0,
        repositories: 1,
        commitHistories: 0,
        introductions: 0,
      });
      expect(
        await prisma.user.findUnique({ where: { userId: set.stayer.userId } }),
      ).not.toBeNull();
      expect(
        await prisma.comment.findUnique({
          where: { commentId: set.keptComment.commentId },
        }),
      ).not.toBeNull();
      expect(
        await prisma.like.findUnique({
          where: { likeId: set.keptLike.likeId },
        }),
      ).not.toBeNull();
      expect(
        await prisma.tag.findUnique({ where: { tagId: set.shared.tagId } }),
      ).not.toBeNull();
    });

    // 옛 서버의 연쇄 삭제 목록에는 자기소개가 없고 introductions.user_id는 NO ACTION이라 탈퇴가 외래키에 걸려 실패했다(개선 후보 56번).
    // 실패하면 한 트랜잭션이 통째로 되돌아가야 한다. 이 시험이 막는 것: 글·댓글을 먼저 지운 채 사용자만 남는 상태.
    it('자기소개가 있으면 실패하고, 아무것도 지워지지 않는다', async () => {
      const set = await setUpWithdrawal();
      await prisma.introduction.create({
        data: { content: '소개', userId: set.leaver.userId, ...row },
      });
      const testBefore = await rowCounts('test');
      const realBefore = await rowCounts('real');

      await expect(repo.withdraw(set.leaver.userId)).rejects.toThrow();

      expect(await rowCounts('test')).toEqual(testBefore);
      expect(await rowCounts('real')).toEqual(realBefore);
      expect(
        await prisma.tag.findUnique({ where: { tagId: set.only.tagId } }),
      ).not.toBeNull();
      expect(
        await prisma.tag.findUnique({ where: { tagId: set.stray.tagId } }),
      ).not.toBeNull();
    });

    // 글·댓글·좋아요가 없는 사용자(가장 흔한 탈퇴)는 글 번호 목록이 빈 배열이다. in: []가 "조건 없음"으로 읽히면
    // 다른 사람의 이미지 행과 태그 연결이 지워진다. 이 시험은 그 사고가 없음을 표별 개수로 본다.
    it('글·댓글·좋아요가 없는 사용자는 자기 행만 지우고 다른 사람의 행은 그대로 둔다', async () => {
      const set = await setUpWithdrawal();
      const lurker = await createUser();
      await prisma.project.create({
        data: {
          title: '프로젝트',
          description: '설명',
          ownerId: lurker.userId,
          ...row,
        },
      });
      await prisma.profileImage.create({
        data: {
          profileImageUrl: 'https://x.test/lurker.png',
          userId: lurker.userId,
          ...row,
        },
      });
      await prisma.githubOauthToken.create({
        data: { encryptedAccessToken: 'x', userId: lurker.userId, ...row },
      });
      const testBefore = await rowCounts('test');
      const realBefore = await rowCounts('real');

      await repo.withdraw(lurker.userId);

      expect(await rowCounts('real')).toEqual(realBefore);
      // 사라진 것은 그 사람의 사용자·프로젝트·프로필 이미지·토큰과, 어느 글에도 이어지지 않은 시험 태그(stray) 하나뿐이다.
      expect(await rowCounts('test')).toEqual({
        ...testBefore,
        users: testBefore.users - 1,
        projects: testBefore.projects - 1,
        profileImages: testBefore.profileImages - 1,
        tokens: testBefore.tokens - 1,
        tags: testBefore.tags - 1,
      });
      expect(
        await prisma.tag.findUnique({ where: { tagId: set.stray.tagId } }),
      ).toBeNull();
    });
  });
});
