import { Logger } from '@nestjs/common';
import { createReadCache } from '../../../test/support/fake-redis.js';
import { BusinessException } from '../../common/error/business.exception.js';
import { ErrorCode } from '../../common/error/error-code.js';
import {
  type GithubClient,
  GithubHttpError,
} from '../../infra/github/github-client.js';
import { InMemoryImageStorage } from '../../infra/storage/in-memory-image-storage.js';
import { InMemoryGithubTokenStore } from '../github-token/in-memory-github-token-store.js';
import type { PostRequest } from './dto/post-request.dto.js';
import type {
  PostForSync,
  PostForWrite,
  PostWriteRepository,
  SavedPost,
} from './post-write.repository.js';
import { PostWriteService } from './post-write.service.js';

const GITHUB_ID = 'g_42';
const TOKEN = 'test-github-token';
const POST_ID = 59n;
const BUCKET = 'https://in-memory-bucket.test/';
const AT = new Date('2026-12-02T10:11:12.345Z');
const SAVED: SavedPost = {
  postId: POST_ID,
  repositoryName: 'GamzaTechBlog',
  tags: ['Spring'],
  createdAt: AT,
  updatedAt: AT,
};
const REQUEST = {
  title: '제목',
  content: '본문',
  tags: ['Spring'],
  commitMessage: '첫 글',
} satisfies PostRequest;
// 수정·삭제 전에 DB에 있던 글이다. 커밋 메시지는 처음 쓸 때의 값이다.
const CREATED_AT = new Date('2026-11-30T01:02:03.004Z');
const BEFORE: PostForWrite = {
  authorGithubId: GITHUB_ID,
  title: '옛 제목',
  content: '옛 본문',
  commitMessage: '처음 메시지',
  repositoryName: 'GamzaTechBlog',
  tagNames: ['Spring'],
  createdAt: CREATED_AT,
  updatedAt: CREATED_AT,
};

// 저장소는 가짜(쿼리는 post-write.repository.spec.ts가 진짜 MySQL로 본다), 이미지 저장소·GitHub 토큰 보관소는 메모리 구현,
// GitHub는 가짜, 캐시는 가짜 Redis 위의 진짜 ReadCache다. 백그라운드 처리는 publishPost가 기다리지 않으므로,
// 마지막 단계(그 글의 postDetail 지우기)가 불릴 때까지 기다린 뒤 결과를 본다.
function setup(
  sync: Partial<PostForSync> = {},
  before: Partial<PostForWrite> = {},
) {
  const storage = new InMemoryImageStorage();
  const tokens = new InMemoryGithubTokenStore();
  tokens.tokens.set(GITHUB_ID, TOKEN);
  const repo = {
    createPost: vi.fn().mockResolvedValue(SAVED),
    findForSync: vi.fn().mockResolvedValue({
      content: REQUEST.content,
      title: REQUEST.title,
      repositoryId: 5n,
      nickname: 'potato',
      ...sync,
    } satisfies PostForSync),
    findImageUrls: vi.fn().mockResolvedValue([]),
    saveSyncedImages: vi.fn().mockResolvedValue(undefined),
    createCommitHistory: vi.fn().mockResolvedValue(undefined),
    findForWrite: vi.fn().mockResolvedValue({
      ...BEFORE,
      ...before,
    } satisfies PostForWrite),
    revisePost: vi.fn().mockResolvedValue({ tags: ['Spring'], updatedAt: AT }),
    deletePost: vi.fn().mockResolvedValue(undefined),
  };
  const github = {
    isTokenValid: vi.fn().mockResolvedValue(true),
    createRepositoryIfNotExists: vi.fn().mockResolvedValue(undefined),
    createOrUpdateFile: vi.fn().mockResolvedValue('sha-1'),
    deleteFile: vi.fn().mockResolvedValue('sha-del'),
  };
  const { cache } = createReadCache();
  const evict = vi.spyOn(cache, 'evict');
  const evictAll = vi.spyOn(cache, 'evictAll');
  const logError = vi
    .spyOn(Logger.prototype, 'error')
    .mockImplementation(() => {});
  const logWarn = vi
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => {});
  const service = new PostWriteService(
    repo as unknown as PostWriteRepository,
    tokens,
    github as unknown as GithubClient,
    storage,
    cache,
  );
  const settled = () =>
    vi.waitFor(() =>
      expect(evict).toHaveBeenCalledWith('postDetail', String(POST_ID)),
    );
  return {
    service,
    repo,
    github,
    storage,
    tokens,
    evict,
    evictAll,
    logError,
    logWarn,
    settled,
  };
}

const upload = (storage: InMemoryImageStorage, key: string) => {
  storage.files.set(key, {
    buffer: Buffer.from(key),
    contentType: 'image/png',
  });
  return `${BUCKET}${key}`;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PostWriteService.publishPost', () => {
  describe('요청 중', () => {
    it('저장한 글로 응답을 만든다: 제목·본문은 요청 그대로, 태그는 이은 태그 이름, 시각은 옛 LocalDateTime 모양이다', async () => {
      const t = setup();

      const response = await t.service.publishPost(GITHUB_ID, REQUEST);

      expect(t.repo.createPost).toHaveBeenCalledWith(GITHUB_ID, {
        title: '제목',
        content: '본문',
        commitMessage: '첫 글',
        tags: ['Spring'],
      });
      expect(response).toEqual({
        postId: 59,
        authorGithubId: GITHUB_ID,
        repositoryName: 'GamzaTechBlog',
        title: '제목',
        content: '본문',
        tags: ['Spring'],
        commitMessage: '첫 글',
        createdAt: '2026-12-02T10:11:12.345',
        updatedAt: '2026-12-02T10:11:12.345',
      });
      await t.settled();
    });

    // DB가 대소문자를 가리지 않고 있는 태그를 찾으므로, 응답에는 요청에 적은 글자가 아니라 찾은 태그의 이름이 나간다.
    it('응답의 태그는 요청의 글자가 아니라 이은 태그의 이름이다', async () => {
      const t = setup();
      t.repo.createPost.mockResolvedValueOnce({ ...SAVED, tags: ['Spring'] });

      const response = await t.service.publishPost(GITHUB_ID, {
        ...REQUEST,
        tags: ['spring', 'spring'],
      });

      expect(response.tags).toEqual(['Spring']);
      await t.settled();
    });

    it('글 목록·상세·태그 캐시 일곱 가지를 모두 지운다', async () => {
      const t = setup();

      await t.service.publishPost(GITHUB_ID, REQUEST);

      expect(t.evictAll.mock.calls.map(([name]) => name).toSorted()).toEqual([
        'allTags',
        'hotPosts',
        'myPosts',
        'postDetail',
        'postsByTag',
        'postsList',
        'searchPosts',
      ]);
      await t.settled();
    });

    it('커밋 메시지가 없으면 null로 저장하고 응답한다', async () => {
      const t = setup();

      const response = await t.service.publishPost(GITHUB_ID, {
        title: '제목',
        content: '본문',
        tags: ['Spring'],
      });

      expect(t.repo.createPost).toHaveBeenCalledWith(
        GITHUB_ID,
        expect.objectContaining({ commitMessage: null }),
      );
      expect(response.commitMessage).toBeNull();
      await t.settled();
    });

    it('보관한 GitHub 토큰이 없으면 404 G001이고 GitHub도 DB도 부르지 않는다', async () => {
      const t = setup();
      t.tokens.tokens.clear();

      await expect(
        t.service.publishPost(GITHUB_ID, REQUEST),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.GITHUB_OAUTH_TOKEN_NOT_FOUND,
      });
      expect(t.github.isTokenValid).not.toHaveBeenCalled();
      expect(t.repo.createPost).not.toHaveBeenCalled();
    });

    it('GitHub가 토큰을 무효라고 하면 401 G002이고 저장하지 않는다', async () => {
      const t = setup();
      t.github.isTokenValid.mockResolvedValueOnce(false);

      await expect(
        t.service.publishPost(GITHUB_ID, REQUEST),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.GITHUB_OAUTH_TOKEN_INVALID,
      });
      expect(t.github.isTokenValid).toHaveBeenCalledWith(TOKEN);
      expect(t.repo.createPost).not.toHaveBeenCalled();
      expect(t.evictAll).not.toHaveBeenCalled();
    });

    it('토큰 확인 중 GitHub의 다른 오류는 그대로 던지고(500) 저장하지 않는다', async () => {
      const t = setup();
      const failure = new GithubHttpError('토큰 확인', 503);
      t.github.isTokenValid.mockRejectedValueOnce(failure);

      await expect(t.service.publishPost(GITHUB_ID, REQUEST)).rejects.toBe(
        failure,
      );
      expect(t.repo.createPost).not.toHaveBeenCalled();
    });

    // 옛 Jackson은 배열이 아닌 tags를 읽지 못해 500이었다. 문자열을 글자 단위 태그로 만들지 않는다.
    it('tags가 배열이 아니면 토큰을 보기 전에 일반 오류(500)로 멈춘다', async () => {
      const t = setup();
      const find = vi.spyOn(t.tokens, 'find');

      const error: unknown = await t.service
        .publishPost(GITHUB_ID, {
          ...REQUEST,
          tags: 'Spring' as unknown as string[],
        })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(BusinessException);
      expect(find).not.toHaveBeenCalled();
      expect(t.repo.createPost).not.toHaveBeenCalled();
    });

    it('tags가 없으면(null) 태그 없이 저장한다', async () => {
      const t = setup();

      await t.service.publishPost(GITHUB_ID, {
        ...REQUEST,
        tags: undefined as unknown as string[],
      });

      expect(t.repo.createPost).toHaveBeenCalledWith(
        GITHUB_ID,
        expect.objectContaining({ tags: null }),
      );
      await t.settled();
    });

    it('저장이 실패하면 던지고, 캐시도 백그라운드도 건드리지 않는다', async () => {
      const t = setup();
      t.repo.createPost.mockRejectedValueOnce(new Error('db down'));

      await expect(t.service.publishPost(GITHUB_ID, REQUEST)).rejects.toThrow(
        'db down',
      );
      expect(t.evictAll).not.toHaveBeenCalled();
      expect(t.repo.findForSync).not.toHaveBeenCalled();
    });

    // 저장은 이미 끝났으므로 GitHub 커밋은 그대로 한다. 응답만 500이다.
    it('캐시 지우기가 실패해도 백그라운드는 돈다', async () => {
      const t = setup();
      t.evictAll.mockRejectedValueOnce(new Error('redis down'));

      await expect(t.service.publishPost(GITHUB_ID, REQUEST)).rejects.toThrow(
        'redis down',
      );
      await t.settled();
      expect(t.github.createOrUpdateFile).toHaveBeenCalled();
    });
  });

  describe('응답 뒤 백그라운드', () => {
    it('닉네임을 주인으로 저장소를 확인하고 글 파일을 커밋한 뒤, 요청의 커밋 메시지로 기록을 남긴다', async () => {
      const t = setup();

      await t.service.publishPost(GITHUB_ID, REQUEST);
      await t.settled();

      expect(t.repo.findForSync).toHaveBeenCalledWith(POST_ID);
      expect(t.github.createRepositoryIfNotExists).toHaveBeenCalledWith(
        TOKEN,
        'potato',
        'GamzaTechBlog',
      );
      expect(t.github.createOrUpdateFile).toHaveBeenCalledWith(
        TOKEN,
        'potato',
        'GamzaTechBlog',
        'PotatoStudy/Spring/59-제목.md',
        '첫 글',
        '본문',
      );
      expect(t.repo.createCommitHistory).toHaveBeenCalledWith(
        POST_ID,
        5n,
        '첫 글',
        'sha-1',
      );
      expect(t.logError).not.toHaveBeenCalled();
    });

    // GitHub에는 기본 메시지로 커밋하지만, 기록에는 요청에 적힌 값이 그대로 남는다(옛 registerCommitHistory). 없으면 null이다(다음 시험).
    it('커밋 메시지가 빈 글자면 GitHub에는 기본 메시지로 커밋하고 기록에는 빈 글자를 남긴다', async () => {
      const t = setup();

      await t.service.publishPost(GITHUB_ID, { ...REQUEST, commitMessage: '' });
      await t.settled();

      expect(t.github.createOrUpdateFile).toHaveBeenCalledWith(
        TOKEN,
        'potato',
        'GamzaTechBlog',
        'PotatoStudy/Spring/59-제목.md',
        'Add: [Spring] 제목',
        '본문',
      );
      expect(t.repo.createCommitHistory).toHaveBeenCalledWith(
        POST_ID,
        5n,
        '',
        'sha-1',
      );
    });

    // 경로와 기본 메시지는 요청의 태그 목록(중복 제거 전)의 첫 칸으로 정한다. 첫 칸이 비면 etc다.
    it('경로와 기본 메시지의 태그는 요청의 첫 태그이고, 비었으면 etc다', async () => {
      const t = setup({ title: 'DB에서 읽은 제목' });

      await t.service.publishPost(GITHUB_ID, {
        ...REQUEST,
        tags: [' ', 'Java'],
        commitMessage: undefined,
      });
      await t.settled();

      expect(t.github.createOrUpdateFile).toHaveBeenCalledWith(
        TOKEN,
        'potato',
        'GamzaTechBlog',
        'PotatoStudy/etc/59-DB에서_읽은_제목.md',
        'Add: [etc] DB에서 읽은 제목',
        '본문',
      );
      expect(t.repo.createCommitHistory).toHaveBeenCalledWith(
        POST_ID,
        5n,
        null,
        'sha-1',
      );
    });

    it('본문의 임시 이미지를 글 폴더로 옮기고 주소를 바꿔 저장·커밋한다. 남의 주소와 옮긴 이미지는 그대로다', async () => {
      const t = setup();
      const tmp = upload(t.storage, 'tmp_images/1_a.png');
      const posted = upload(t.storage, 'post-images/3/2_b.png');
      const foreign = 'https://other.test/tmp_images/x.png';
      const moved = `${BUCKET}post-images/59/1_a.png`;
      t.repo.findForSync.mockResolvedValueOnce({
        content: `![a](${tmp})\n![b](${posted})\n![c](${foreign})`,
        title: '제목',
        repositoryId: 5n,
        nickname: 'potato',
      });

      await t.service.publishPost(GITHUB_ID, REQUEST);
      await t.settled();

      const synced = `![a](${moved})\n![b](${posted})\n![c](${foreign})`;
      expect(Array.from(t.storage.files.keys()).toSorted()).toEqual([
        'post-images/3/2_b.png',
        'post-images/59/1_a.png',
      ]);
      expect(t.repo.saveSyncedImages).toHaveBeenCalledWith(POST_ID, synced, [
        moved,
        posted,
      ]);
      expect(t.github.createOrUpdateFile).toHaveBeenCalledWith(
        TOKEN,
        'potato',
        'GamzaTechBlog',
        'PotatoStudy/Spring/59-제목.md',
        '첫 글',
        synced,
      );
    });

    it('옮길 이미지가 없으면 본문은 그대로(null) 두고 이미지 행만 다시 쓴다', async () => {
      const t = setup();

      await t.service.publishPost(GITHUB_ID, REQUEST);
      await t.settled();

      expect(t.repo.saveSyncedImages).toHaveBeenCalledWith(POST_ID, null, []);
    });

    it('주소에 $가 있어도 글자 그대로 바꾼다', async () => {
      const t = setup();
      const tmp = upload(t.storage, 'tmp_images/1_$&.png');
      t.repo.findForSync.mockResolvedValueOnce({
        content: `![a](${tmp})`,
        title: '제목',
        repositoryId: 5n,
        nickname: 'potato',
      });

      await t.service.publishPost(GITHUB_ID, REQUEST);
      await t.settled();

      expect(t.repo.saveSyncedImages).toHaveBeenCalledWith(
        POST_ID,
        `![a](${BUCKET}post-images/59/1_$&.png)`,
        [`${BUCKET}post-images/59/1_$&.png`],
      );
    });

    // 수정(5c-3)과 같은 정리 규칙이다. 새 글에는 이어 둔 이미지가 없어서 실제로는 지울 것이 없다.
    it('전에 이어 둔 이미지 중 새 본문에 없는 것은 저장소에서 지운다', async () => {
      const t = setup();
      const kept = upload(t.storage, 'post-images/59/kept.png');
      const dropped = upload(t.storage, 'post-images/59/dropped.png');
      t.repo.findImageUrls.mockResolvedValueOnce([dropped, kept]);
      t.repo.findForSync.mockResolvedValueOnce({
        content: `![k](${kept})`,
        title: '제목',
        repositoryId: 5n,
        nickname: 'potato',
      });

      await t.service.publishPost(GITHUB_ID, REQUEST);
      await t.settled();

      expect(Array.from(t.storage.files.keys())).toEqual([
        'post-images/59/kept.png',
      ]);
      expect(t.repo.saveSyncedImages).toHaveBeenCalledWith(POST_ID, null, [
        kept,
      ]);
    });

    // 옛 동작(개선 후보 48번): 첫 옮기기가 두 곳을 모두 바꾸고, 두 번째 옮기기는 원본이 없어 실패한다.
    // 그래서 DB도 GitHub도 바뀌지 않고, 이미지는 글 폴더로 옮겨져 본문의 임시 주소는 깨진다.
    it('같은 임시 이미지가 두 번 나오면 두 번째 옮기기가 실패해 이후 단계를 모두 건너뛴다', async () => {
      const t = setup();
      const tmp = upload(t.storage, 'tmp_images/1_a.png');
      t.repo.findForSync.mockResolvedValueOnce({
        content: `![a](${tmp}) ![a](${tmp})`,
        title: '제목',
        repositoryId: 5n,
        nickname: 'potato',
      });

      await t.service.publishPost(GITHUB_ID, REQUEST);
      await t.settled();

      expect(Array.from(t.storage.files.keys())).toEqual([
        'post-images/59/1_a.png',
      ]);
      expect(t.repo.saveSyncedImages).not.toHaveBeenCalled();
      expect(t.github.createOrUpdateFile).not.toHaveBeenCalled();
      expect(t.logError).toHaveBeenCalledWith(
        '게시물 백그라운드 처리 중 오류 postId=59',
        expect.any(String),
      );
    });

    it('GitHub 커밋이 실패하면 기록을 남기지 않고 로그만 남기며, 그 글의 상세 캐시는 지운다', async () => {
      const t = setup();
      t.github.createOrUpdateFile.mockRejectedValueOnce(
        new GithubHttpError('파일 커밋', 409),
      );

      await t.service.publishPost(GITHUB_ID, REQUEST);
      await t.settled();

      expect(t.repo.saveSyncedImages).toHaveBeenCalled();
      expect(t.repo.createCommitHistory).not.toHaveBeenCalled();
      expect(t.logError).toHaveBeenCalledWith(
        '게시물 백그라운드 처리 중 오류 postId=59',
        expect.stringContaining('파일 커밋 실패: HTTP 409'),
      );
    });

    it('저장소 만들기가 실패하면 커밋하지 않는다', async () => {
      const t = setup();
      t.github.createRepositoryIfNotExists.mockRejectedValueOnce(
        new GithubHttpError('저장소 만들기', 422),
      );

      await t.service.publishPost(GITHUB_ID, REQUEST);
      await t.settled();

      expect(t.github.createOrUpdateFile).not.toHaveBeenCalled();
      expect(t.repo.createCommitHistory).not.toHaveBeenCalled();
      expect(t.logError).toHaveBeenCalledTimes(1);
    });

    it('글이 그새 지워졌으면 로그만 남기고 그 글의 상세 캐시는 지운다', async () => {
      const t = setup();
      t.repo.findForSync.mockResolvedValueOnce(null);

      await t.service.publishPost(GITHUB_ID, REQUEST);
      await t.settled();

      expect(t.github.createRepositoryIfNotExists).not.toHaveBeenCalled();
      expect(t.logError).toHaveBeenCalledWith(
        '게시물 백그라운드 처리 중 오류 postId=59',
        expect.stringContaining('게시물을 찾을 수 없습니다 id: 59'),
      );
    });

    it('마지막 캐시 지우기가 실패해도 밖으로 던지지 않고 로그만 남긴다', async () => {
      const t = setup();
      t.evict.mockRejectedValueOnce(new Error('redis down'));

      await t.service.publishPost(GITHUB_ID, REQUEST);
      await t.settled();
      await vi.waitFor(() =>
        expect(t.logError).toHaveBeenCalledWith(
          '게시물 백그라운드 처리 뒤 캐시 지우기 실패 postId=59',
          expect.stringContaining('redis down'),
        ),
      );
      expect(t.repo.createCommitHistory).toHaveBeenCalled();
    });

    it('로그에 토큰을 싣지 않는다', async () => {
      const t = setup();
      t.github.createOrUpdateFile.mockRejectedValueOnce(
        new GithubHttpError('파일 커밋', 500),
      );

      await t.service.publishPost(GITHUB_ID, REQUEST);
      await t.settled();

      expect(JSON.stringify(t.logError.mock.calls)).not.toContain(TOKEN);
    });
  });
});

describe('PostWriteService.revisePost', () => {
  const REVISE = {
    title: '제목',
    content: '본문',
    tags: ['Spring'],
    commitMessage: '고침',
  } satisfies PostRequest;

  describe('요청 중', () => {
    it('고친 글로 응답한다: 본문은 옮긴 뒤의 것, 태그는 이은 태그 이름, 커밋 메시지는 글에 저장돼 있던 값이다', async () => {
      const t = setup();
      t.repo.revisePost.mockResolvedValueOnce({
        tags: ['Spring', 'Java'],
        updatedAt: AT,
      });

      const response = await t.service.revisePost(GITHUB_ID, POST_ID, {
        ...REVISE,
        tags: ['spring', 'java'],
      });

      expect(t.repo.findForWrite).toHaveBeenCalledWith(POST_ID);
      expect(t.repo.revisePost).toHaveBeenCalledWith(POST_ID, {
        title: '제목',
        content: '본문',
        touchUpdatedAt: true,
        tags: ['spring', 'java'],
        imageUrls: [],
      });
      expect(response).toEqual({
        postId: 59,
        authorGithubId: GITHUB_ID,
        repositoryName: 'GamzaTechBlog',
        title: '제목',
        content: '본문',
        tags: ['Spring', 'Java'],
        commitMessage: '처음 메시지',
        createdAt: '2026-11-30T01:02:03.004',
        updatedAt: '2026-12-02T10:11:12.345',
      });
      await t.settled();
    });

    // 옛 JPA는 값이 바뀐 엔티티만 UPDATE했다. 태그만 바꾼 수정은 글의 updated_at을 건드리지 않는다.
    it('제목과 본문이 그대로면 updated_at을 바꾸지 않게 넘긴다', async () => {
      const t = setup({}, { title: '제목', content: '본문' });

      await t.service.revisePost(GITHUB_ID, POST_ID, {
        ...REVISE,
        tags: ['다른 태그'],
      });

      expect(t.repo.revisePost).toHaveBeenCalledWith(
        POST_ID,
        expect.objectContaining({ touchUpdatedAt: false }),
      );
      await t.settled();
    });

    it.each([
      ['제목만', { title: '새 제목' }],
      ['본문만', { content: '새 본문' }],
    ])('%s 바뀌어도 updated_at을 바꾸게 넘긴다', async (_, change) => {
      const t = setup({}, { title: '제목', content: '본문' });

      await t.service.revisePost(GITHUB_ID, POST_ID, { ...REVISE, ...change });

      expect(t.repo.revisePost).toHaveBeenCalledWith(
        POST_ID,
        expect.objectContaining({ touchUpdatedAt: true }),
      );
      await t.settled();
    });

    // 요청의 본문이 DB와 같아도, 남아 있던 임시 이미지를 옮겨 본문이 바뀌면 옛 JPA는 UPDATE했다.
    it('본문 글자가 같아도 임시 이미지를 옮겨 바뀌면 updated_at을 바꾸게 넘긴다', async () => {
      const t = setup();
      const tmp = upload(t.storage, 'tmp_images/1_a.png');
      const same = `![a](${tmp})`;
      t.repo.findForWrite.mockResolvedValueOnce({
        ...BEFORE,
        title: '제목',
        content: same,
      });

      await t.service.revisePost(GITHUB_ID, POST_ID, {
        ...REVISE,
        content: same,
      });

      expect(t.repo.revisePost).toHaveBeenCalledWith(
        POST_ID,
        expect.objectContaining({
          content: `![a](${BUCKET}post-images/59/1_a.png)`,
          touchUpdatedAt: true,
        }),
      );
      await t.settled();
    });

    it('글 목록·상세·태그 캐시 일곱 가지를 모두 지운다', async () => {
      const t = setup();

      await t.service.revisePost(GITHUB_ID, POST_ID, REVISE);

      expect(t.evictAll.mock.calls.map(([name]) => name)).toEqual([
        'hotPosts',
        'postDetail',
        'postsList',
        'myPosts',
        'searchPosts',
        'postsByTag',
        'allTags',
      ]);
      await t.settled();
    });

    it('본문의 임시 이미지를 글 폴더로 옮기고, 전에 이어 둔 이미지 중 새 본문에 없는 것은 저장소에서 지운다', async () => {
      const t = setup();
      const tmp = upload(t.storage, 'tmp_images/1_a.png');
      const kept = upload(t.storage, 'post-images/59/kept.png');
      const dropped = upload(t.storage, 'post-images/59/dropped.png');
      t.repo.findImageUrls.mockResolvedValueOnce([dropped, kept]);
      const moved = `${BUCKET}post-images/59/1_a.png`;

      const response = await t.service.revisePost(GITHUB_ID, POST_ID, {
        ...REVISE,
        content: `![k](${kept}) ![a](${tmp}) ![o](https://elsewhere.test/o.png)`,
      });

      expect(Array.from(t.storage.files.keys()).sort()).toEqual([
        'post-images/59/1_a.png',
        'post-images/59/kept.png',
      ]);
      const content = `![k](${kept}) ![a](${moved}) ![o](https://elsewhere.test/o.png)`;
      expect(t.repo.revisePost).toHaveBeenCalledWith(
        POST_ID,
        expect.objectContaining({ content, imageUrls: [kept, moved] }),
      );
      expect(response.content).toBe(content);
      await t.settled();
    });

    // 옛 순서: 이미지 정리 → 토큰 확인. 토큰이 없으면 실패하지만 이미지 저장소의 변경은 되돌리지 않는다(개선 후보 52번).
    it.each([
      [
        '없으면 404 G001',
        (t: ReturnType<typeof setup>) => t.tokens.tokens.clear(),
        'G001',
      ],
      [
        '무효면 401 G002',
        (t: ReturnType<typeof setup>) =>
          t.github.isTokenValid.mockResolvedValueOnce(false),
        'G002',
      ],
    ])(
      'GitHub 토큰이 %s이고, 이미지 정리는 이미 일어났으며 DB·캐시는 그대로다',
      async (_, breakToken, code) => {
        const t = setup();
        breakToken(t);
        const tmp = upload(t.storage, 'tmp_images/1_a.png');
        const dropped = upload(t.storage, 'post-images/59/dropped.png');
        t.repo.findImageUrls.mockResolvedValueOnce([dropped]);

        await expect(
          t.service.revisePost(GITHUB_ID, POST_ID, {
            ...REVISE,
            content: `![a](${tmp})`,
          }),
        ).rejects.toMatchObject({ errorCode: { code } });

        expect(Array.from(t.storage.files.keys())).toEqual([
          'post-images/59/1_a.png',
        ]);
        expect(t.repo.revisePost).not.toHaveBeenCalled();
        expect(t.evictAll).not.toHaveBeenCalled();
        expect(t.github.createOrUpdateFile).not.toHaveBeenCalled();
      },
    );

    it('글이 없으면 404 P001이고 이미지도 토큰도 보지 않는다', async () => {
      const t = setup();
      t.repo.findForWrite.mockResolvedValueOnce(null);

      await expect(
        t.service.revisePost(GITHUB_ID, POST_ID, REVISE),
      ).rejects.toMatchObject({ errorCode: ErrorCode.POST_NOT_FOUND });

      expect(t.repo.findImageUrls).not.toHaveBeenCalled();
      expect(t.github.isTokenValid).not.toHaveBeenCalled();
    });

    // ADMIN도 마찬가지다. 서비스는 githubId만 비교한다(옛 validateOwnership).
    it('남의 글이면 403 C006이고 이미지도 토큰도 보지 않는다', async () => {
      const t = setup({}, { authorGithubId: 'g_other' });

      await expect(
        t.service.revisePost(GITHUB_ID, POST_ID, REVISE),
      ).rejects.toMatchObject({ errorCode: ErrorCode.HANDLE_ACCESS_DENIED });

      expect(t.repo.findImageUrls).not.toHaveBeenCalled();
      expect(t.github.isTokenValid).not.toHaveBeenCalled();
    });

    it('tags가 배열이 아니면 글을 읽기 전에 일반 오류(500)로 멈춘다', async () => {
      const t = setup();

      await expect(
        t.service.revisePost(GITHUB_ID, POST_ID, {
          ...REVISE,
          tags: 'Spring' as unknown as string[],
        }),
      ).rejects.toThrow('tags는 배열이어야 합니다');

      expect(t.repo.findForWrite).not.toHaveBeenCalled();
    });

    // 옛 글 수정 경로는 저장소 오류를 잡지 않는다. 버킷 주소가 아닌 행(본문에 직접 넣은 data 이미지, 개선 후보 50번)을 빼면 수정이 실패한다.
    it('안 쓰게 된 이미지가 저장소 주소가 아니면 500 U012로 실패하고 토큰도 DB도 건드리지 않는다', async () => {
      const t = setup();
      t.repo.findImageUrls.mockResolvedValueOnce([
        'data:image/png;base64,AAAA',
      ]);

      await expect(
        t.service.revisePost(GITHUB_ID, POST_ID, REVISE),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.PROFILE_IMAGE_DELETE_FAILED,
      });

      expect(t.github.isTokenValid).not.toHaveBeenCalled();
      expect(t.repo.revisePost).not.toHaveBeenCalled();
    });

    // 개선 후보 48번: 글 작성과 달리 수정은 요청 중에 옮기므로 오류가 응답으로 나간다. 첫 이미지는 이미 옮겨졌다.
    it('같은 임시 이미지가 두 번 나오면 두 번째 옮기기가 실패해 500 U011이다', async () => {
      const t = setup();
      const tmp = upload(t.storage, 'tmp_images/1_a.png');

      await expect(
        t.service.revisePost(GITHUB_ID, POST_ID, {
          ...REVISE,
          content: `![a](${tmp}) ![a](${tmp})`,
        }),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.PROFILE_IMAGE_UPLOAD_FAILED,
      });

      expect(Array.from(t.storage.files.keys())).toEqual([
        'post-images/59/1_a.png',
      ]);
      expect(t.repo.revisePost).not.toHaveBeenCalled();
    });

    it('저장이 실패하면 던지고, 캐시도 백그라운드도 건드리지 않는다', async () => {
      const t = setup();
      t.repo.revisePost.mockRejectedValueOnce(new Error('db down'));

      await expect(
        t.service.revisePost(GITHUB_ID, POST_ID, REVISE),
      ).rejects.toThrow('db down');

      expect(t.evictAll).not.toHaveBeenCalled();
      expect(t.repo.findForSync).not.toHaveBeenCalled();
    });
  });

  describe('응답 뒤 백그라운드', () => {
    it('경로가 그대로면 옛 파일을 지우지 않고 새 내용을 커밋한 뒤, 요청의 커밋 메시지로 기록을 남긴다', async () => {
      const t = setup({}, { title: '제목' });

      await t.service.revisePost(GITHUB_ID, POST_ID, REVISE);
      await t.settled();

      expect(t.github.createRepositoryIfNotExists).toHaveBeenCalledWith(
        TOKEN,
        'potato',
        'GamzaTechBlog',
      );
      expect(t.github.deleteFile).not.toHaveBeenCalled();
      expect(t.github.createOrUpdateFile).toHaveBeenCalledWith(
        TOKEN,
        'potato',
        'GamzaTechBlog',
        'PotatoStudy/Spring/59-제목.md',
        '고침',
        '본문',
      );
      expect(t.repo.createCommitHistory).toHaveBeenCalledWith(
        POST_ID,
        5n,
        '고침',
        'sha-1',
      );
      expect(t.logError).not.toHaveBeenCalled();
    });

    // 요청 중에 이미 옮겼으므로 보통은 바뀌는 것이 없다. 옛 코드도 백그라운드에서 syncImages를 한 번 더 불렀다.
    it('이미지를 한 번 더 맞춘다(본문이 그대로면 null로 넘긴다)', async () => {
      const t = setup({}, { title: '제목' });

      await t.service.revisePost(GITHUB_ID, POST_ID, REVISE);
      await t.settled();

      expect(t.repo.saveSyncedImages).toHaveBeenCalledWith(POST_ID, null, []);
    });

    it('커밋 메시지가 없으면 기본 메시지 Update로 커밋하고 기록에는 null을 남긴다', async () => {
      const t = setup({}, { title: '제목' });

      await t.service.revisePost(GITHUB_ID, POST_ID, {
        ...REVISE,
        commitMessage: undefined,
      });
      await t.settled();

      expect(t.github.createOrUpdateFile).toHaveBeenCalledWith(
        TOKEN,
        'potato',
        'GamzaTechBlog',
        'PotatoStudy/Spring/59-제목.md',
        'Update: [Spring] 제목',
        '본문',
      );
      expect(t.repo.createCommitHistory).toHaveBeenCalledWith(
        POST_ID,
        5n,
        null,
        'sha-1',
      );
    });

    it('제목이 바뀌어 경로가 다르면 저장소 확인 → 옛 파일 지우기 → 새 파일 커밋 순서다', async () => {
      const t = setup();

      await t.service.revisePost(GITHUB_ID, POST_ID, REVISE);
      await t.settled();

      expect(t.github.deleteFile).toHaveBeenCalledWith(
        TOKEN,
        'potato',
        'GamzaTechBlog',
        'PotatoStudy/Spring/59-옛_제목.md',
        'Delete(old): 59-옛_제목.md',
      );
      const [ensured] =
        t.github.createRepositoryIfNotExists.mock.invocationCallOrder;
      const [deleted] = t.github.deleteFile.mock.invocationCallOrder;
      const [saved] = t.github.createOrUpdateFile.mock.invocationCallOrder;
      expect(ensured).toBeLessThan(deleted);
      expect(deleted).toBeLessThan(saved);
    });

    // 옛 경로는 DB에 이어져 있던 태그 이름(빈 이름은 뺀다)으로, 새 경로는 요청의 태그 그대로 만든다.
    // 대소문자만 다르거나 첫 태그가 빈 글은 아무것도 안 바꿔도 두 경로가 달라진다(개선 후보 53번).
    it.each([
      ['대소문자만 다른 태그', ['Spring'], ['spring'], 'Spring', 'spring'],
      ['빈 첫 태그', [' ', 'java'], [' ', 'java'], 'java', 'etc'],
    ])(
      '%s: 옛 경로는 DB의 태그 이름, 새 경로는 요청의 태그로 만든다',
      async (_, tagNames, tags, oldDir, newDir) => {
        const t = setup({}, { title: '제목', tagNames });

        await t.service.revisePost(GITHUB_ID, POST_ID, { ...REVISE, tags });
        await t.settled();

        expect(t.github.deleteFile).toHaveBeenCalledWith(
          TOKEN,
          'potato',
          'GamzaTechBlog',
          `PotatoStudy/${oldDir}/59-제목.md`,
          'Delete(old): 59-제목.md',
        );
        expect(t.github.createOrUpdateFile).toHaveBeenCalledWith(
          TOKEN,
          'potato',
          'GamzaTechBlog',
          `PotatoStudy/${newDir}/59-제목.md`,
          '고침',
          '본문',
        );
      },
    );

    // 옛 processPostRevision은 404를 따로 잡지 않았다. 옛 파일이 없으면 새 파일도 커밋하지 않고 끝난다(개선 후보 53번).
    it('옛 파일 지우기가 404면 새 파일을 커밋하지 않고 오류 로그만 남긴다', async () => {
      const t = setup();
      t.github.deleteFile.mockRejectedValueOnce(
        new GithubHttpError('GitHub 파일 삭제', 404),
      );

      await t.service.revisePost(GITHUB_ID, POST_ID, REVISE);
      await t.settled();

      expect(t.github.createOrUpdateFile).not.toHaveBeenCalled();
      expect(t.repo.createCommitHistory).not.toHaveBeenCalled();
      expect(t.logError).toHaveBeenCalledWith(
        '게시물 수정 백그라운드 처리 중 오류 postId=59',
        expect.stringContaining('HTTP 404'),
      );
    });

    it('로그에 토큰을 싣지 않는다', async () => {
      const t = setup();
      t.github.createOrUpdateFile.mockRejectedValueOnce(
        new GithubHttpError('파일 커밋', 500),
      );

      await t.service.revisePost(GITHUB_ID, POST_ID, REVISE);
      await t.settled();

      expect(t.logError).toHaveBeenCalled();
      expect(JSON.stringify(t.logError.mock.calls)).not.toContain(TOKEN);
    });
  });
});

describe('PostWriteService.removePost', () => {
  describe('요청 중', () => {
    it('이미지 파일을 지우고 글을 지운 뒤 캐시 일곱 가지를 지운다', async () => {
      const t = setup();
      const image = upload(t.storage, 'post-images/59/a.png');
      upload(t.storage, 'post-images/60/b.png');
      t.repo.findImageUrls.mockResolvedValueOnce([image]);

      await expect(
        t.service.removePost(GITHUB_ID, POST_ID),
      ).resolves.toBeUndefined();

      expect(Array.from(t.storage.files.keys())).toEqual([
        'post-images/60/b.png',
      ]);
      expect(t.repo.deletePost).toHaveBeenCalledWith(POST_ID);
      expect(t.evictAll.mock.calls.map(([name]) => name)).toEqual([
        'hotPosts',
        'postDetail',
        'postsList',
        'myPosts',
        'searchPosts',
        'postsByTag',
        'allTags',
      ]);
      await t.settled();
    });

    // 옛 deleteImagesForPost는 파일마다 실패를 잡아 경고만 남기고 넘어갔다(저장소 주소가 아닌 data 이미지 행도).
    it('이미지 파일 지우기가 실패해도 경고만 남기고 글을 지운다', async () => {
      const t = setup();
      const image = upload(t.storage, 'post-images/59/a.png');
      t.repo.findImageUrls.mockResolvedValueOnce([
        'data:image/png;base64,AAAA',
        image,
      ]);

      await t.service.removePost(GITHUB_ID, POST_ID);

      expect(t.storage.files.size).toBe(0);
      expect(t.logWarn).toHaveBeenCalledWith(
        expect.stringContaining('이미지 삭제 실패, 계속 진행합니다 postId=59'),
      );
      expect(t.repo.deletePost).toHaveBeenCalledWith(POST_ID);
      await t.settled();
    });

    it.each([
      [
        '글이 없으면 404 P001',
        (t: ReturnType<typeof setup>) =>
          t.repo.findForWrite.mockResolvedValueOnce(null),
        'P001',
      ],
      [
        '남의 글이면 403 C006',
        (t: ReturnType<typeof setup>) =>
          t.repo.findForWrite.mockResolvedValueOnce({
            ...BEFORE,
            authorGithubId: 'g_other',
          }),
        'C006',
      ],
      [
        'GitHub 토큰이 없으면 404 G001',
        (t: ReturnType<typeof setup>) => t.tokens.tokens.clear(),
        'G001',
      ],
      [
        'GitHub 토큰이 무효면 401 G002',
        (t: ReturnType<typeof setup>) =>
          t.github.isTokenValid.mockResolvedValueOnce(false),
        'G002',
      ],
    ])('%s이고 아무것도 지우지 않는다', async (_, breakIt, code) => {
      const t = setup();
      breakIt(t);
      upload(t.storage, 'post-images/59/a.png');

      await expect(
        t.service.removePost(GITHUB_ID, POST_ID),
      ).rejects.toMatchObject({ errorCode: { code } });

      expect(t.storage.files.size).toBe(1);
      expect(t.repo.findImageUrls).not.toHaveBeenCalled();
      expect(t.repo.deletePost).not.toHaveBeenCalled();
      expect(t.evictAll).not.toHaveBeenCalled();
    });

    it('글 지우기가 실패하면 던지고, 캐시도 백그라운드도 건드리지 않는다', async () => {
      const t = setup();
      t.repo.deletePost.mockRejectedValueOnce(new Error('db down'));

      await expect(t.service.removePost(GITHUB_ID, POST_ID)).rejects.toThrow(
        'db down',
      );

      expect(t.evictAll).not.toHaveBeenCalled();
      expect(t.github.deleteFile).not.toHaveBeenCalled();
    });
  });

  describe('응답 뒤 백그라운드', () => {
    // 저장소 주인으로 닉네임이 아니라 githubId를 쓴다(옛 코드 그대로, 개선 후보 47번). 저장소 확인은 하지 않는다.
    it('githubId를 주인으로, 지운 글의 제목과 DB의 태그로 만든 경로의 파일을 지운다', async () => {
      const t = setup({}, { tagNames: [' ', 'java'] });

      await t.service.removePost(GITHUB_ID, POST_ID);
      await t.settled();

      expect(t.github.deleteFile).toHaveBeenCalledWith(
        TOKEN,
        GITHUB_ID,
        'GamzaTechBlog',
        'PotatoStudy/java/59-옛_제목.md',
        'Delete(old): 59-옛_제목.md',
      );
      expect(t.github.createRepositoryIfNotExists).not.toHaveBeenCalled();
      expect(t.logError).not.toHaveBeenCalled();
    });

    it('GitHub가 404면 경고만 남긴다', async () => {
      const t = setup();
      t.github.deleteFile.mockRejectedValueOnce(
        new GithubHttpError('GitHub 파일 삭제', 404),
      );

      await t.service.removePost(GITHUB_ID, POST_ID);
      await t.settled();

      expect(t.logWarn).toHaveBeenCalledWith(
        'GitHub 404 -> 무시 (path=옛 제목, postId=59)',
      );
      expect(t.logError).not.toHaveBeenCalled();
    });

    it('GitHub의 다른 오류는 오류 로그로 남기고, 그 글의 상세 캐시는 지운다', async () => {
      const t = setup();
      t.github.deleteFile.mockRejectedValueOnce(
        new GithubHttpError('GitHub 파일 삭제', 500),
      );

      await t.service.removePost(GITHUB_ID, POST_ID);
      await t.settled();

      expect(t.logError).toHaveBeenCalledWith(
        '게시물 삭제 백그라운드 처리 중 오류 postId=59',
        expect.stringContaining('HTTP 500'),
      );
      expect(JSON.stringify(t.logError.mock.calls)).not.toContain(TOKEN);
    });
  });
});
