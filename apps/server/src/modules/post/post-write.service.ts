import { Injectable, Logger } from '@nestjs/common';
import { BusinessException } from '../../common/error/business.exception.js';
import { ErrorCode } from '../../common/error/error-code.js';
import { toLocalDateTime } from '../../common/local-date-time.js';
import { type CacheName, ReadCache } from '../../common/read-cache.js';
import { GithubClient } from '../../infra/github/github-client.js';
import { ImageStorage } from '../../infra/storage/image-storage.js';
import { GithubTokenStore } from '../github-token/github-token-store.js';
import type { PostRequest } from './dto/post-request.dto.js';
import type { PostResponse } from './dto/post-response.dto.js';
import {
  BLOG_REPO_NAME,
  commitMessageOrDefault,
  postPath,
} from './post-github.js';
import { extractImageUrls } from './post-image-urls.js';
import { PostWriteRepository } from './post-write.repository.js';

// 글을 쓰면 지우는 캐시다(옛 @CacheEvict의 allEntries와 커밋 뒤 allTags). 쓰기가 성공한 뒤에만 지운다(D2).
const POST_WRITE_CACHES: readonly CacheName[] = [
  'hotPosts',
  'postDetail',
  'postsList',
  'myPosts',
  'searchPosts',
  'postsByTag',
  'allTags',
];

// 임시 이미지가 있는 폴더 표시다. 이 글자가 든 주소만 글 폴더로 옮긴다(옛 moveTemporaryToPost).
const TEMPORARY_IMAGE_MARK = '/tmp_images/';

// 옛 PostServiceImpl의 글 쓰기와 PostProcessingService(응답 뒤 백그라운드 처리), PostImageServiceImpl.syncImages를 옮겼다.
// @Injectable: Nest가 만들어 생성자에 필요한 부품(저장소, GitHub 토큰 보관소, GitHub 클라이언트, 이미지 저장소, 캐시)을 넣어 준다.
@Injectable()
export class PostWriteService {
  private readonly logger = new Logger(PostWriteService.name);

  constructor(
    private readonly posts: PostWriteRepository,
    private readonly githubTokens: GithubTokenStore,
    private readonly github: GithubClient,
    private readonly storage: ImageStorage,
    private readonly cache: ReadCache,
  ) {}

  // 옛 publishPost. 토큰을 먼저 확인하고(없으면 404 G001, 무효면 401 G002), 한 트랜잭션으로 저장한 뒤 캐시를 지운다.
  // GitHub 커밋과 이미지 옮기기는 응답을 기다리지 않는 백그라운드다. 실패해도 응답은 성공이고 로그만 남는다(옛 @Async).
  // 요청 본문은 검사하지 않는다(옛 컨트롤러에 @Valid가 없었다). 제목이 없는 등 DB가 거부하는 값은 500이다.
  async publishPost(
    githubId: string,
    request: PostRequest,
  ): Promise<PostResponse> {
    const tags = tagsOf(request.tags);
    const commitMessage = request.commitMessage ?? null;
    const token = await this.validToken(githubId);

    const saved = await this.posts.createPost(githubId, {
      title: request.title,
      content: request.content,
      commitMessage,
      tags,
    });

    // 백그라운드를 먼저 시작한다. 캐시 지우기가 실패(Redis 오류)해도 DB는 이미 저장됐으므로 GitHub 커밋은 한다(옛 afterCommit과 같다).
    void this.processPublishing(saved.postId, token, commitMessage, tags);
    await this.evictPostCaches();

    return {
      postId: Number(saved.postId),
      authorGithubId: githubId,
      repositoryName: saved.repositoryName,
      title: request.title,
      content: request.content,
      tags: saved.tags,
      commitMessage,
      createdAt: toLocalDateTime(saved.createdAt),
      updatedAt: toLocalDateTime(saved.updatedAt),
    };
  }

  // 옛 GithubTokenValidator.validateAndGetGitHubAccessToken. 보관한 토큰이 없으면 404 G001, GitHub가 401이면 401 G002다.
  // GitHub의 다른 오류(403, 5xx, 연결 실패)는 그대로 던져서 500이 된다.
  private async validToken(githubId: string): Promise<string> {
    const token = await this.githubTokens.find(githubId);
    if (token === null)
      throw new BusinessException(ErrorCode.GITHUB_OAUTH_TOKEN_NOT_FOUND);
    if (!(await this.github.isTokenValid(token)))
      throw new BusinessException(ErrorCode.GITHUB_OAUTH_TOKEN_INVALID);
    return token;
  }

  private async evictPostCaches(): Promise<void> {
    for (const name of POST_WRITE_CACHES) await this.cache.evictAll(name);
  }

  // 옛 processPostPublishing. 이미지를 글 폴더로 옮기고, 사용자 저장소에 글 파일을 커밋하고, 커밋 기록을 남긴다.
  // 어떤 실패도 밖으로 던지지 않는다(던지면 아무도 받지 않는 거부가 되어 프로세스가 죽는다). 끝나면 성공이든 실패든 그 글의 postDetail을 지운다.
  // 실패는 로그로만 남고 사용자에게는 알려지지 않는다(옛 동작, 개선 후보 49번).
  private async processPublishing(
    postId: bigint,
    token: string,
    commitMessage: string | null,
    tags: readonly string[] | null,
  ): Promise<void> {
    try {
      const post = await this.posts.findForSync(postId);
      if (post === null)
        throw new Error(`게시물을 찾을 수 없습니다 id: ${postId}`);
      const content = await this.syncImages(postId, post.content);

      // 저장소 주인은 작성자의 닉네임이다(옛 코드 그대로). 닉네임은 가입 때의 GitHub 아이디라서, 그 뒤 아이디를 바꾼 사용자는 실패한다(개선 후보 47번).
      const owner = post.nickname;
      await this.github.createRepositoryIfNotExists(
        token,
        owner,
        BLOG_REPO_NAME,
      );
      const sha = await this.github.createOrUpdateFile(
        token,
        owner,
        BLOG_REPO_NAME,
        postPath(postId, post.title, tags),
        commitMessageOrDefault(commitMessage, 'Add', tags, post.title),
        content,
      );
      await this.posts.createCommitHistory(
        postId,
        post.repositoryId,
        commitMessage,
        sha,
      );
    } catch (error) {
      this.logger.error(
        `게시물 백그라운드 처리 중 오류 postId=${postId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
    try {
      await this.cache.evict('postDetail', String(postId));
    } catch (error) {
      this.logger.error(
        `게시물 백그라운드 처리 뒤 캐시 지우기 실패 postId=${postId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  // 옛 PostImageServiceImpl.syncImages. 본문의 임시 이미지를 post-images/<글번호>로 옮기고 주소를 바꾼 뒤,
  // 전에 이어 둔 이미지 중 새 본문에 없는 것은 저장소에서 지우고 이미지 행을 새 본문의 주소로 바꿔 넣는다. 바뀐 본문을 돌려준다.
  // 같은 임시 주소가 본문에 두 번 나오면 두 번째 옮기기가 실패한다(이미 옮겨져 원본이 없다). 옛 코드 그대로다(개선 후보 48번).
  private async syncImages(postId: bigint, content: string): Promise<string> {
    const ownsUrl = (url: string) => this.storage.ownsUrl(url);
    let synced = content;
    for (const url of extractImageUrls(content, ownsUrl)) {
      if (!url.includes(TEMPORARY_IMAGE_MARK)) continue;
      const moved = await this.storage.move(url, `post-images/${postId}`);
      // 함수로 넘겨야 주소에 든 $ 같은 글자를 바꾸기 규칙으로 읽지 않는다.
      synced = synced.replaceAll(url, () => moved);
    }

    const previous = await this.posts.findImageUrls(postId);
    const current = extractImageUrls(synced, ownsUrl);
    for (const url of previous) {
      if (!current.includes(url)) await this.storage.deleteByUrl(url);
    }
    await this.posts.saveSyncedImages(
      postId,
      synced === content ? null : synced,
      current,
    );
    return synced;
  }
}

// 요청 본문은 검사하지 않지만, 배열이 아닌 tags(예: 문자열)는 옛 Jackson이 본문을 읽지 못해 500이었다.
// 문자열을 글자 단위로 쪼개 태그로 만들지 않도록 여기서 막는다(일반 Error는 전역 필터가 500 C004로 바꾼다).
function tagsOf(tags: unknown): string[] | null {
  if (tags == null) return null;
  if (!Array.isArray(tags)) throw new Error('tags는 배열이어야 합니다');
  return tags as string[];
}
