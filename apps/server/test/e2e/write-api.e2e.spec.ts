import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Redis } from 'ioredis';
import { AppModule } from '../../src/app.module.js';
import { ErrorCode } from '../../src/common/error/error-code.js';
import {
  GithubClient,
  GithubHttpError,
} from '../../src/infra/github/github-client.js';
import { type Prisma } from '../../src/infra/prisma/generated/client.js';
import { PrismaService } from '../../src/infra/prisma/prisma.service.js';
import { ImageStorage } from '../../src/infra/storage/image-storage.js';
import { InMemoryImageStorage } from '../../src/infra/storage/in-memory-image-storage.js';
import { AuthService } from '../../src/modules/auth/auth.service.js';
import { InMemoryTokenStore } from '../../src/modules/auth/in-memory-token-store.js';
import { JwtTokenService } from '../../src/modules/auth/jwt-token.service.js';
import { TokenStore } from '../../src/modules/auth/token-store.js';
import { GithubTokenStore } from '../../src/modules/github-token/github-token-store.js';
import { InMemoryGithubTokenStore } from '../../src/modules/github-token/in-memory-github-token-store.js';
import { postPath } from '../../src/modules/post/post-github.js';
import { FakeRedis } from '../support/fake-redis.js';
import { databaseReachable as reachable } from '../support/test-database.js';

// 앱 전체(AppModule)를 진짜 MySQL로 띄우고 쓰기 API를 진짜 HTTP로 이어서 부르는 시험이다(M6-7).
// 다른 시험은 층마다 따로 본다: 컨트롤러는 가짜 서비스로, 서비스는 가짜 저장소로, 저장소는 HTTP 없이. 이 시험은 그것들이 모듈로 실제 이어진 모양을 본다.
// 진짜가 아닌 것은 넷뿐이다: GitHub(가짜 클라이언트, 진짜 GitHub를 부르지 않는다), 이미지 저장소(메모리), Redis(가짜), 로그인(시험이 토큰을 직접 만든다).
// 만드는 사용자는 모두 githubId가 PREFIX로, 태그는 TAG_PREFIX로 시작하고 시험이 끝나면 지운다. 개발 DB의 복원한 실제 행은 건드리지 않는다
// (끝에서 표별 개수가 그대로인지 본다). 이 파일은 *.e2e.spec.ts라서 vitest의 db 묶음에서 다른 DB 시험과 한 번에 하나씩 돈다.
const PREFIX = 'e2e_w_test_';
// 닉네임은 PREFIX로 시작하지 않는다: 가짜 GitHub가 "githubId가 주인으로 온" 요청(글 삭제)과 "닉네임이 주인으로 온" 요청(글 수정·작성)을 접두사로 가른다.
const NICK_PREFIX = 'e2e-nick-';
const TAG_PREFIX = 'e2e-tag-';
const OLD = new Date(Date.UTC(2020, 0, 1));
const row = { createdAt: OLD, updatedAt: OLD };
// 내용은 보지 않는다(옛 서버도 확장자만 봤다).
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

type UserRole = Prisma.UserUncheckedCreateInput['role'];
interface TestUser {
  readonly userId: bigint;
  readonly githubId: string;
  readonly nickname: string;
}

// GitHub에 실제로 요청하지 않는 가짜다. 부른 내용을 적어 두고, 로그인 쪽 요청은 부르면 시험이 알아채게 던진다.
class FakeGithub extends GithubClient {
  readonly repos: string[] = [];
  readonly puts: { owner: string; path: string; message: string }[] = [];
  readonly deletes: { owner: string; path: string; message: string }[] = [];
  private shas = 0;

  exchangeCode(): Promise<string> {
    return this.unused('exchangeCode');
  }

  fetchProfile(): Promise<never> {
    return this.unused('fetchProfile');
  }

  fetchPrimaryEmail(): Promise<string> {
    return this.unused('fetchPrimaryEmail');
  }

  isTokenValid(): Promise<boolean> {
    return Promise.resolve(true);
  }

  createRepositoryIfNotExists(
    _token: string,
    owner: string,
    repoName: string,
  ): Promise<void> {
    this.repos.push(`${owner}/${repoName}`);
    return Promise.resolve();
  }

  createOrUpdateFile(
    _token: string,
    owner: string,
    _repoName: string,
    path: string,
    message: string,
  ): Promise<string> {
    this.puts.push({ owner, path, message });
    this.shas += 1;
    return Promise.resolve(`sha-${this.shas}`);
  }

  // 글 삭제는 주인 자리에 githubId를 넘겨서 진짜 GitHub에서는 늘 404다(옛 코드 그대로, 개선 후보 47번). 가짜도 그렇게 한다.
  // 글 수정의 옛 파일 삭제는 닉네임을 넘기므로 성공한다.
  deleteFile(
    _token: string,
    owner: string,
    _repoName: string,
    path: string,
    message: string,
  ): Promise<string> {
    this.deletes.push({ owner, path, message });
    if (owner.startsWith(PREFIX))
      return Promise.reject(new GithubHttpError('GitHub 파일 삭제', 404));
    return Promise.resolve('sha-deleted');
  }

  private unused(name: string): Promise<never> {
    return Promise.reject(new Error(`이 시험에서 ${name}를 부르면 안 된다`));
  }
}

describe.skipIf(!reachable)(
  '쓰기 API: 앱 전체를 이어서 확인 (진짜 MySQL)',
  () => {
    const github = new FakeGithub();
    const storage = new InMemoryImageStorage();
    const githubTokens = new InMemoryGithubTokenStore();
    let app: INestApplication | undefined;
    let baseUrl: string;
    let prisma: PrismaService;
    let jwt: JwtTokenService;
    let auth: AuthService;
    let realBefore: Awaited<ReturnType<typeof realRowCounts>> | undefined;

    let uid: string;
    let author: TestUser;
    let mate: TestUser;
    let admin: TestUser;
    let newbie: TestUser;

    beforeAll(async () => {
      // 앱은 DATABASE_URL로 개발 DB에 연결한다. 주소는 앱의 ConfigModule이 환경변수(CI)나 apps/server/.env(로컬)에서 읽는다. 이 파일이 연결 가능 여부를 본 주소도 같은 곳에서 온다.
      // 앱을 닫을 때 RedisModule이 연결을 끊으려고 disconnect를 부른다. 가짜에는 없어서 빈 함수를 달아 준다.
      const redis = Object.assign(new FakeRedis(), { disconnect: () => {} });
      const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(GithubClient)
        .useValue(github)
        .overrideProvider(ImageStorage)
        .useValue(storage)
        .overrideProvider(Redis)
        .useValue(redis.asRedis())
        .overrideProvider(TokenStore)
        .useClass(InMemoryTokenStore)
        .overrideProvider(GithubTokenStore)
        .useValue(githubTokens)
        .compile();
      app = moduleRef.createNestApplication();
      await app.listen(0);
      baseUrl = await app.getUrl();
      prisma = moduleRef.get(PrismaService);
      jwt = moduleRef.get(JwtTokenService);
      auth = moduleRef.get(AuthService);
      realBefore = await realRowCounts();
    });

    afterAll(async () => {
      try {
        // 이 파일이 복원한 실제 행을 하나도 바꾸지 않았는지 표별 개수로 본다. beforeAll이 끝까지 못 돌았으면 비교할 것이 없다(진짜 오류를 가리지 않는다).
        if (realBefore) expect(await realRowCounts()).toEqual(realBefore);
      } finally {
        await app?.close();
      }
    });

    // 시험 사용자와 태그를 지운다. 자식 행부터 지운다(외래키). 복원한 실제 데이터는 접두사로 걸러서 건드리지 않는다.
    afterEach(async () => {
      const mine = { githubId: { startsWith: PREFIX } };
      const ofMine = { post: { user: mine } };
      await prisma.commitHistory.deleteMany({ where: ofMine });
      await prisma.postImage.deleteMany({ where: ofMine });
      // 답글이 달린 댓글은 답글부터 지운다. 답글이 없는 댓글 지우기를 깊이만큼 되풀이한다.
      for (;;) {
        const leaves = await prisma.comment.findMany({
          where: { OR: [ofMine, { user: mine }], replies: { none: {} } },
          select: { commentId: true },
        });
        if (leaves.length === 0) break;
        await prisma.comment.deleteMany({
          where: { commentId: { in: leaves.map((leaf) => leaf.commentId) } },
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
      storage.files.clear();
      githubTokens.tokens.clear();
      github.repos.length = 0;
      github.puts.length = 0;
      github.deletes.length = 0;
    });

    beforeEach(async () => {
      // 글 삭제와 탈퇴는 어느 글에도 이어지지 않은 태그를 DB 전체에서 지운다. 개발 DB의 실제 태그가 그런 상태로 있으면
      // 이 시험이 그 태그를 지워 버리므로, 시험 전용이 아닌 그런 태그가 있으면 시험을 실패시키고 멈춘다.
      const realOrphans = await prisma.tag.count({
        where: {
          postTags: { none: {} },
          NOT: { tagName: { startsWith: TAG_PREFIX } },
        },
      });
      expect(
        realOrphans,
        '이어진 글이 없는 실제 태그가 있어 이 시험을 멈춘다(글 삭제·탈퇴가 지워 버린다)',
      ).toBe(0);
      uid = randomUUID().slice(0, 8);
      author = await createUser('author', 'USER');
      mate = await createUser('mate', 'USER');
      admin = await createUser('admin', 'ADMIN');
      newbie = await createUser('newbie', 'PRE_REGISTER');
      // 글 쓰기·수정·삭제는 GitHub 토큰이 있어야 한다.
      githubTokens.tokens.set(author.githubId, 'gh-token');
      githubTokens.tokens.set(mate.githubId, 'gh-token');
    });

    async function createUser(name: string, role: UserRole): Promise<TestUser> {
      const created = await prisma.user.create({
        data: {
          githubId: `${PREFIX}${name}-${uid}`,
          name: '시험 사용자',
          nickname: `${NICK_PREFIX}${name}-${uid}`,
          email: `e2e-${name}-${uid}@example.test`,
          role,
          ...row,
        },
      });
      return {
        userId: created.userId,
        githubId: created.githubId,
        nickname: created.nickname,
      };
    }

    // 시험 사용자가 아닌(복원한 실제) 행의 표별 개수다.
    async function realRowCounts() {
      const user = { githubId: { not: { startsWith: PREFIX } } };
      const ofPost = { post: { user } };
      return {
        users: await prisma.user.count({ where: user }),
        posts: await prisma.post.count({ where: { user } }),
        postImages: await prisma.postImage.count({ where: ofPost }),
        comments: await prisma.comment.count({ where: ofPost }),
        likes: await prisma.like.count({ where: ofPost }),
        postTags: await prisma.postTag.count({ where: ofPost }),
        tags: await prisma.tag.count({
          where: { tagName: { not: { startsWith: TAG_PREFIX } } },
        }),
        projects: await prisma.project.count({ where: { owner: user } }),
        profileImages: await prisma.profileImage.count({ where: { user } }),
        tokens: await prisma.githubOauthToken.count({ where: { user } }),
        repositories: await prisma.repository.count({ where: { user } }),
        commitHistories: await prisma.commitHistory.count({ where: ofPost }),
        introductions: await prisma.introduction.count({ where: { user } }),
      };
    }

    // 방금 재발급받은 것처럼 DB의 지금 role로 토큰을 만든다. 탈퇴해서 없는 사용자는 아직 만료되지 않은 토큰을 쓰는 셈이다.
    async function authorization(
      who?: TestUser,
    ): Promise<Record<string, string>> {
      if (!who) return {};
      const { githubId } = who;
      const row = await prisma.user.findUnique({ where: { githubId } });
      const role = row?.role ?? 'USER';
      return {
        authorization: `Bearer ${jwt.createAccessToken({ githubId, role, sid: 'e2e' })}`,
      };
    }

    // 진짜 HTTP로 JSON을 주고받는다. 본문이 없는 요청에는 content-type을 붙이지 않는다.
    async function call(
      method: 'GET' | 'POST' | 'PUT' | 'DELETE',
      path: string,
      who?: TestUser,
      body?: unknown,
    ) {
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          ...(await authorization(who)),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        // GET에는 본문을 붙이지 않는다(본문이 없는 요청이다).
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: res.status, body: await res.json() };
    }

    // 파일 한 개를 멀티파트로 올린다.
    async function upload(
      method: 'POST' | 'PUT',
      path: string,
      who: TestUser,
      field: string,
      fileName: string,
    ) {
      const form = new FormData();
      form.append(field, new Blob([PNG]), fileName);
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: await authorization(who),
        body: form,
      });
      return { status: res.status, body: await res.json() };
    }

    const tag = (name: string) => `${TAG_PREFIX}${uid}-${name}`;
    const wait = { timeout: 10_000 };

    // 응답 뒤 백그라운드가 GitHub에 커밋하고 커밋 기록을 남길 때까지 기다린다. 끝나기 전에 시험이 사용자를 지우면 뒤늦은 쓰기가 외래키에 걸린다.
    const committed = (postId: bigint, count: number) =>
      vi.waitFor(async () => {
        expect(await prisma.commitHistory.count({ where: { postId } })).toBe(
          count,
        );
      }, wait);

    async function publish(
      who: TestUser,
      overrides: { title?: string; content?: string; tags?: string[] } = {},
    ) {
      const body = {
        title: `e2e 제목 ${uid}`,
        content: '본문',
        tags: [tag('t')],
        commitMessage: '첫 글',
        ...overrides,
      };
      const res = await call('POST', '/api/v1/posts', who, body);
      expect(res.status).toBe(200);
      const postId = BigInt(res.body.data.postId);
      await committed(postId, 1);
      return { postId, body, res };
    }

    const titlesOf = (res: {
      body: { data: { content: { title: string }[] } };
    }) => res.body.data.content.map((post) => post.title);

    it('글 작성 → 읽기에 보임 → 수정 → 삭제를 거치고, GitHub 호출과 태그 정리가 따른다', async () => {
      const [a, b, c] = [tag('a'), tag('b'), tag('c')];
      const title = `e2e 제목 ${uid}`;
      // 목록을 먼저 읽어 캐시에 넣는다. 작성이 그 캐시를 지우는지 보려는 것이다.
      expect(titlesOf(await call('GET', '/api/v1/posts'))).not.toContain(title);

      const created = await call('POST', '/api/v1/posts', author, {
        title,
        content: '본문 첫 줄',
        tags: [a, b],
        commitMessage: '첫 글',
      });
      expect(created).toMatchObject({
        status: 200,
        body: {
          status: 201,
          message: '게시물 작성 성공',
          data: {
            authorGithubId: author.githubId,
            repositoryName: 'GamzaTechBlog',
            title,
            tags: [a, b],
            commitMessage: '첫 글',
          },
        },
      });
      const postId = BigInt(created.body.data.postId);

      // 응답 뒤 백그라운드: 닉네임을 주인으로 저장소를 확인하고 글 파일을 커밋한 뒤 커밋 기록을 남긴다.
      await committed(postId, 1);
      expect(github.repos).toContain(`${author.nickname}/GamzaTechBlog`);
      expect(github.puts).toEqual([
        {
          owner: author.nickname,
          path: postPath(postId, title, [a, b]),
          message: '첫 글',
        },
      ]);

      // 읽기에 보인다: 목록(작성이 캐시를 지웠다)과 상세.
      expect(titlesOf(await call('GET', '/api/v1/posts'))).toContain(title);
      expect(await call('GET', `/api/v1/posts/${postId}`)).toMatchObject({
        status: 200,
        body: { data: { title, content: '본문 첫 줄' } },
      });

      // 수정: 제목과 태그(b를 빼고 c를 더함)를 바꾼다. 응답의 commitMessage는 글에 저장된 처음 값이다(개선 후보 55번).
      const title2 = `e2e 새 제목 ${uid}`;
      const revised = await call('PUT', `/api/v1/posts/${postId}`, author, {
        title: title2,
        content: '본문 수정',
        tags: [a, c],
        commitMessage: '수정 메시지',
      });
      expect(revised).toMatchObject({
        status: 200,
        body: {
          status: 200,
          message: '게시물 수정 성공',
          data: { title: title2, tags: [a, c], commitMessage: '첫 글' },
        },
      });
      // 경로가 바뀌어서 옛 파일을 지우고(닉네임이 주인) 새 파일을 커밋한다. 커밋 기록이 하나 더 생긴다.
      await committed(postId, 2);
      expect(github.deletes).toEqual([
        expect.objectContaining({
          owner: author.nickname,
          path: postPath(postId, title, [a, b]),
        }),
      ]);
      expect(github.puts[1]).toEqual({
        owner: author.nickname,
        path: postPath(postId, title2, [a, c]),
        message: '수정 메시지',
      });
      // 뺀 태그 b는 어느 글에도 이어지지 않지만 지워지지 않는다(개선 후보 54번).
      expect(
        await prisma.tag.findUnique({ where: { tagName: b } }),
      ).not.toBeNull();
      expect(await call('GET', `/api/v1/posts/${postId}`)).toMatchObject({
        body: { data: { title: title2, content: '본문 수정' } },
      });

      // 삭제: 글과 딸린 행이 사라지고, 어느 글에도 이어지지 않은 태그는 전부 지워진다(b도 함께).
      const removed = await call('DELETE', `/api/v1/posts/${postId}`, author);
      expect(removed).toMatchObject({
        status: 200,
        body: { status: 200, message: '게시물 삭제 성공' },
      });
      expect(removed.body).not.toHaveProperty('data');
      expect(await prisma.post.count({ where: { postId } })).toBe(0);
      expect(await prisma.commitHistory.count({ where: { postId } })).toBe(0);
      expect(
        await prisma.tag.count({
          where: { tagName: { startsWith: TAG_PREFIX } },
        }),
      ).toBe(0);
      // 글 삭제의 GitHub 파일 삭제는 주인 자리에 githubId를 넘겨 404가 되고 경고만 남는다(개선 후보 47번).
      await vi.waitFor(
        () =>
          expect(github.deletes[1]).toMatchObject({
            owner: author.githubId,
            path: postPath(postId, title2, [a, c]),
          }),
        wait,
      );
      expect(await call('GET', `/api/v1/posts/${postId}`)).toMatchObject({
        status: 404,
        body: { code: 'P001' },
      });
      expect(titlesOf(await call('GET', '/api/v1/posts'))).not.toContain(
        title2,
      );
    });

    it('남의 글은 고치거나 지울 수 없다 (ADMIN도)', async () => {
      const { postId } = await publish(author);

      for (const who of [mate, admin]) {
        const edit = await call('PUT', `/api/v1/posts/${postId}`, who, {
          title: '가로채기',
          content: 'x',
          tags: [],
        });
        expect(edit).toMatchObject({ status: 403, body: { code: 'C006' } });
        const remove = await call('DELETE', `/api/v1/posts/${postId}`, who);
        expect(remove).toMatchObject({ status: 403, body: { code: 'C006' } });
      }
      expect(await prisma.post.count({ where: { postId } })).toBe(1);
      expect(github.puts).toHaveLength(1);
      expect(github.deletes).toHaveLength(0);
    });

    it('본문의 임시 이미지는 글 폴더로 옮겨지고, 수정에서 빼면 지워진다', async () => {
      const uploaded = await upload(
        'POST',
        '/api/v1/posts/images',
        author,
        'file',
        'a.png',
      );
      expect(uploaded).toMatchObject({ status: 200, body: { status: 201 } });
      const tempUrl: string = uploaded.body.data;
      expect(tempUrl).toContain('/tmp_images/');

      const { postId } = await publish(author, {
        content: `그림\n![a](${tempUrl})`,
      });

      // 응답 뒤 백그라운드가 임시 이미지를 post-images/<글번호>로 옮기고, 본문 주소와 이미지 행을 바꾼다.
      await vi.waitFor(async () => {
        expect(await prisma.postImage.count({ where: { postId } })).toBe(1);
      }, wait);
      const image = await prisma.postImage.findFirstOrThrow({
        where: { postId },
      });
      expect(image.imageUrl).toContain(`/post-images/${postId}/`);
      const keys = () => [...storage.files.keys()];
      expect(keys().filter((key) => key.startsWith('tmp_images/'))).toEqual([]);
      expect(
        keys().filter((key) => key.startsWith(`post-images/${postId}/`)),
      ).toHaveLength(1);
      expect(await call('GET', `/api/v1/posts/${postId}`)).toMatchObject({
        body: { data: { content: `그림\n![a](${image.imageUrl})` } },
      });

      // 수정에서 이미지를 빼면 저장소의 파일과 이미지 행이 사라진다.
      const revised = await call('PUT', `/api/v1/posts/${postId}`, author, {
        title: `e2e 제목 ${uid}`,
        content: '그림 없음',
        tags: [tag('t')],
      });
      expect(revised.status).toBe(200);
      expect(await prisma.postImage.count({ where: { postId } })).toBe(0);
      expect(keys()).toEqual([]);
      await committed(postId, 2);
    });

    it('댓글·답글·좋아요를 이어서 쓰고 지운다', async () => {
      const { postId } = await publish(author);
      const detail = () => call('GET', `/api/v1/posts/${postId}`);
      await detail(); // 상세를 캐시에 넣는다. 댓글·좋아요가 그 캐시를 지우는지 보려는 것이다.

      // 댓글(mate) → 답글(author)
      const top = await call(
        'POST',
        `/api/v1/comment/${postId}/comments`,
        mate,
        {
          content: '첫 댓글',
        },
      );
      expect(top).toMatchObject({
        status: 200,
        body: { status: 201, message: '댓글이 등록되었습니다.' },
      });
      const topId: number = top.body.data.commentId;
      const reply = await call(
        'POST',
        `/api/v1/comment/${postId}/comments`,
        author,
        {
          content: '답글',
          parentCommentId: topId,
        },
      );
      expect(reply.status).toBe(200);
      expect(JSON.stringify((await detail()).body.data)).toContain('답글');
      expect(await prisma.comment.count({ where: { postId } })).toBe(2);

      // 좋아요(mate): 한 번 누르면 true, 취소하면 false. 글 쓴 사람은 누르지 않았으니 false다.
      const liked = (who: TestUser) =>
        call('GET', `/api/v1/likes/${postId}/liked`, who);
      const likesCount = async () => (await detail()).body.data.likesCount;
      expect((await liked(mate)).body.data).toBe(false);
      expect(await likesCount()).toBe(0); // 상세를 캐시에 넣어 둔다.
      expect(await call('POST', `/api/v1/likes/${postId}`, mate)).toMatchObject(
        {
          status: 200,
        },
      );
      expect((await liked(mate)).body.data).toBe(true);
      expect((await liked(author)).body.data).toBe(false);
      expect(await prisma.like.count({ where: { postId } })).toBe(1);
      expect(await likesCount()).toBe(1); // 좋아요가 상세 캐시를 지운다.
      expect(
        await call('DELETE', `/api/v1/likes/${postId}`, mate),
      ).toMatchObject({
        status: 200,
      });
      expect((await liked(mate)).body.data).toBe(false);
      expect(await likesCount()).toBe(0);

      // 남의 댓글은 지울 수 없다(403 CM002). 쓴 사람이 부모 댓글을 지우면 답글도 함께 지워진다.
      const forbidden = await call(
        'DELETE',
        `/api/v1/comment/${topId}`,
        author,
      );
      expect(forbidden).toMatchObject({ status: 403, body: { code: 'CM002' } });
      const deleted = await call('DELETE', `/api/v1/comment/${topId}`, mate);
      expect(deleted).toMatchObject({
        status: 200,
        body: { message: '댓글이 삭제되었습니다.' },
      });
      expect(await prisma.comment.count({ where: { postId } })).toBe(0);
      expect(JSON.stringify((await detail()).body.data)).not.toContain('답글');
    });

    it('자기소개를 쓰고 지운다. 가입을 끝내지 않은 사용자는 쓸 수 없다', async () => {
      const intros = () => call('GET', '/api/v1/intros');
      const content = `e2e 소개 ${uid}`;
      expect(JSON.stringify((await intros()).body.data)).not.toContain(content);

      const created = await call('POST', '/api/v1/intros', author, { content });
      expect(created).toMatchObject({
        status: 200,
        body: { status: 201, message: '자기소개 작성 성공' },
      });
      expect(JSON.stringify((await intros()).body.data)).toContain(content);

      expect(
        await call('POST', '/api/v1/intros', newbie, { content: '가입 전' }),
      ).toMatchObject({ status: 403, body: { data: 'J005' } });

      const introId: number = created.body.data.introId;
      expect(
        await call('DELETE', `/api/v1/intros/${introId}`, author),
      ).toMatchObject({ status: 200, body: { message: '자기소개 삭제 성공' } });
      expect(JSON.stringify((await intros()).body.data)).not.toContain(content);
    });

    it('프로필 완성 → 승인 → 수정이 이어진다', async () => {
      const role = (who: TestUser) => call('GET', '/api/v1/users/me/role', who);
      const fields = {
        email: `e2e-${uid}@example.com`,
        studentNumber: `9${Math.floor(Math.random() * 1e8)}`,
        gamjaBatch: 9,
        position: 'BACKEND',
      };
      expect((await role(newbie)).body.data).toBe('PRE_REGISTER');

      // 완성하면 승인 대기(PENDING)가 된다.
      const completed = await call(
        'POST',
        '/api/v1/users/me/complete',
        newbie,
        fields,
      );
      expect(completed).toMatchObject({
        status: 200,
        body: { data: { githubId: newbie.githubId, role: 'PENDING' } },
      });
      expect((await role(newbie)).body.data).toBe('PENDING');
      const pending = await call('GET', '/api/admin/users/pending', admin);
      expect(
        pending.body.data.map((user: { userId: number }) =>
          BigInt(user.userId),
        ),
      ).toContain(newbie.userId);

      // 관리자만 승인한다. 일반 사용자는 403이다.
      expect(
        await call('PUT', `/api/admin/users/${newbie.userId}/approve`, mate),
      ).toMatchObject({ status: 403, body: { data: 'J005' } });
      expect(
        await call('PUT', `/api/admin/users/${newbie.userId}/approve`, admin),
      ).toMatchObject({ status: 200, body: { message: '사용자 승인 완료' } });
      expect((await role(newbie)).body.data).toBe('USER');

      // 승인된 사용자는 프로필을 고칠 수 있고, 읽으면 바뀐 값이 나온다.
      const updated = await call(
        'PUT',
        '/api/v1/users/me/update/profile',
        newbie,
        {
          ...fields,
          gamjaBatch: 10,
        },
      );
      expect(updated).toMatchObject({
        status: 200,
        body: { message: '프로필이 수정되었습니다', data: { gamjaBatch: 10 } },
      });
      expect(
        await call('GET', '/api/v1/users/me/get/profile', newbie),
      ).toMatchObject({ body: { data: { gamjaBatch: 10, role: 'USER' } } });
    });

    it('프로필 이미지를 올리고, 바꾸고, 지운다', async () => {
      const profile = () => call('GET', '/api/v1/users/me/get/profile', author);
      const first = await upload(
        'PUT',
        '/api/v1/profile-images',
        author,
        'imageFile',
        'me.png',
      );
      expect(first).toMatchObject({
        status: 200,
        body: { message: '프로필 이미지 수정 성공' },
      });
      const firstUrl: string = first.body.data.imageUrl;
      expect(firstUrl).toContain('/profile-images/');
      expect((await profile()).body.data.profileImageUrl).toBe(firstUrl);

      // 바꾸면 옛 파일이 저장소에서 지워지고 행은 하나다.
      const second = await upload(
        'PUT',
        '/api/v1/profile-images',
        author,
        'imageFile',
        'me2.png',
      );
      expect(second.status).toBe(200);
      expect(second.body.data.imageUrl).not.toBe(firstUrl);
      expect(storage.files.size).toBe(1);
      expect(
        await prisma.profileImage.count({ where: { userId: author.userId } }),
      ).toBe(1);
      expect((await profile()).body.data.profileImageUrl).toBe(
        second.body.data.imageUrl,
      );

      expect(
        await call('DELETE', '/api/v1/profile-images', author),
      ).toMatchObject({ status: 200 });
      expect(storage.files.size).toBe(0);
      expect(
        await prisma.profileImage.count({ where: { userId: author.userId } }),
      ).toBe(0);
      expect((await profile()).body.data.profileImageUrl).toBeNull();
    });

    it('탈퇴하면 그 사람의 글·댓글·좋아요·이미지가 모두 사라지고 다른 사람의 것은 남는다', async () => {
      // mate가 탈퇴한다. mate의 글(이미지 있음), author의 글에 단 댓글, 좋아요, 프로필 이미지, 프로젝트가 있다.
      const temp = await upload(
        'POST',
        '/api/v1/posts/images',
        mate,
        'file',
        'm.png',
      );
      const own = await publish(mate, { content: `![m](${temp.body.data})` });
      await vi.waitFor(async () => {
        expect(
          await prisma.postImage.count({ where: { postId: own.postId } }),
        ).toBe(1);
      }, wait);
      const others = await publish(author);
      await call('POST', `/api/v1/comment/${others.postId}/comments`, mate, {
        content: '탈퇴 전 댓글',
      });
      await call('POST', `/api/v1/comment/${own.postId}/comments`, author, {
        content: '남의 글에 단 댓글',
      });
      await call('POST', `/api/v1/likes/${others.postId}`, mate);
      await upload(
        'PUT',
        '/api/v1/profile-images',
        mate,
        'imageFile',
        'me.png',
      );
      await prisma.project.create({
        data: {
          title: '프로젝트',
          description: '설명',
          ownerId: mate.userId,
          ...row,
        },
      });
      expect(storage.files.size).toBe(2); // 글 이미지 하나, 프로필 이미지 하나

      // 탈퇴하는 기기가 아닌 다른 기기의 로그인
      const phone = await auth.startLogin({
        githubId: mate.githubId,
        role: 'USER',
      });
      const withdrawn = await call('DELETE', '/api/v1/users/me/withdraw', mate);
      expect(withdrawn).toMatchObject({
        status: 200,
        body: { status: 200, message: '삭제되었습니다' },
      });
      expect(withdrawn.body).not.toHaveProperty('data');

      // 그 사람의 것은 모두 사라지고, author의 글과 사용자는 남는다.
      expect(storage.files.size).toBe(0);
      const gone = { userId: mate.userId };
      expect(await prisma.user.count({ where: gone })).toBe(0);
      expect(await prisma.post.count({ where: gone })).toBe(0);
      expect(await prisma.comment.count({ where: gone })).toBe(0);
      expect(await prisma.like.count({ where: gone })).toBe(0);
      expect(await prisma.profileImage.count({ where: gone })).toBe(0);
      expect(
        await prisma.project.count({ where: { ownerId: mate.userId } }),
      ).toBe(0);
      expect(await prisma.repository.count({ where: gone })).toBe(0);
      expect(
        await prisma.post.count({ where: { postId: others.postId } }),
      ).toBe(1);
      expect(
        await prisma.comment.count({ where: { postId: others.postId } }),
      ).toBe(0);
      expect(
        await prisma.user.count({ where: { userId: author.userId } }),
      ).toBe(1);
      // 같은 GitHub 계정으로 재가입해도 다른 기기에 남은 옛 토큰으로 새 계정에 들어갈 수 없다.
      await prisma.user.create({
        data: {
          githubId: mate.githubId,
          name: '재가입',
          nickname: mate.nickname,
          role: 'PRE_REGISTER',
          ...row,
        },
      });
      await expect(auth.reissue(phone.refreshToken)).rejects.toMatchObject({
        errorCode: ErrorCode.JWT_NOT_FOUND,
      });
      await prisma.user.delete({ where: { githubId: mate.githubId } });
      // 만료되지 않은 토큰은 가드를 지나지만, 사용자가 없어서 읽기도 쓰기도 되지 않는다.
      expect(
        await call('GET', '/api/v1/users/me/get/profile', mate),
      ).toMatchObject({ status: 404, body: { code: 'U001' } });
      for (const [path, body] of [
        [`/api/v1/likes/${others.postId}`],
        [`/api/v1/comment/${others.postId}/comments`, { content: '탈퇴 뒤' }],
        ['/api/v1/intros', { content: `e2e 소개 ${uid}` }],
      ] as const) {
        expect(await call('POST', path, mate, body), path).toMatchObject({
          status: 404,
          body: { code: 'U001' },
        });
      }
    });

    it('자기소개를 쓴 사람의 탈퇴는 옛 서버처럼 실패하고 아무것도 지워지지 않는다', async () => {
      const own = await publish(mate);
      await call('POST', '/api/v1/intros', mate, {
        content: `e2e 소개 ${uid}`,
      });

      const withdrawn = await call('DELETE', '/api/v1/users/me/withdraw', mate);

      expect(withdrawn).toMatchObject({ status: 500, body: { code: 'C004' } });
      expect(await prisma.user.count({ where: { userId: mate.userId } })).toBe(
        1,
      );
      expect(await prisma.post.count({ where: { postId: own.postId } })).toBe(
        1,
      );
      expect(
        await prisma.introduction.count({ where: { userId: mate.userId } }),
      ).toBe(1);
    });

    it('토큰이 없거나 가입을 끝내지 않은 사용자는 쓰기 API를 부를 수 없다', async () => {
      // 번호가 붙은 경로는 존재할 수 없는 번호를 쓴다. 가드가 막지 못하는 회귀가 생겨도 복원한 실제 행(예: 승인 API가 1번 회원의 역할을 바꾸는 일)은 건드리지 않는다.
      const NONE = '999999999999';
      const writes: [
        method: 'POST' | 'PUT' | 'DELETE',
        path: string,
        body?: unknown,
      ][] = [
        ['POST', '/api/v1/posts', { title: 't', content: 'c', tags: [] }],
        [
          'PUT',
          `/api/v1/posts/${NONE}`,
          { title: 't', content: 'c', tags: [] },
        ],
        ['DELETE', `/api/v1/posts/${NONE}`],
        ['POST', `/api/v1/comment/${NONE}/comments`, { content: 'c' }],
        ['DELETE', `/api/v1/comment/${NONE}`],
        ['POST', `/api/v1/likes/${NONE}`],
        ['DELETE', `/api/v1/likes/${NONE}`],
        ['POST', '/api/v1/intros', { content: 'c' }],
        ['DELETE', `/api/v1/intros/${NONE}`],
        ['PUT', '/api/v1/users/me/update/profile', {}],
        ['DELETE', '/api/v1/users/me/withdraw'],
        ['DELETE', '/api/v1/profile-images'],
        ['PUT', `/api/admin/users/${NONE}/approve`],
      ];
      for (const [method, path, body] of writes) {
        const anonymous = await call(method, path, undefined, body);
        expect(anonymous, `${method} ${path} (토큰 없음)`).toMatchObject({
          status: 403,
          body: { data: 'J004' },
        });
        // 가입을 끝내지 않은 사용자(PRE_REGISTER)는 기본 규칙(USER, ADMIN)에 걸린다.
        const early = await call(method, path, newbie, body);
        expect(early, `${method} ${path} (가입 전)`).toMatchObject({
          status: 403,
          body: { data: 'J005' },
        });
      }
      expect(github.puts).toHaveLength(0);
    });
  },
);
