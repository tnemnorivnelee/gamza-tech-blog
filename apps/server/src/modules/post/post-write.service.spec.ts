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

// 저장소는 가짜(쿼리는 post-write.repository.spec.ts가 진짜 MySQL로 본다), 이미지 저장소·GitHub 토큰 보관소는 메모리 구현,
// GitHub는 가짜, 캐시는 가짜 Redis 위의 진짜 ReadCache다. 백그라운드 처리는 publishPost가 기다리지 않으므로,
// 마지막 단계(그 글의 postDetail 지우기)가 불릴 때까지 기다린 뒤 결과를 본다.
function setup(sync: Partial<PostForSync> = {}) {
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
  };
  const github = {
    isTokenValid: vi.fn().mockResolvedValue(true),
    createRepositoryIfNotExists: vi.fn().mockResolvedValue(undefined),
    createOrUpdateFile: vi.fn().mockResolvedValue('sha-1'),
  };
  const { cache } = createReadCache();
  const evict = vi.spyOn(cache, 'evict');
  const evictAll = vi.spyOn(cache, 'evictAll');
  const logError = vi
    .spyOn(Logger.prototype, 'error')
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
