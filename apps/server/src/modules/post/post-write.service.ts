import { Injectable, Logger } from '@nestjs/common';
import { BusinessException } from '../../common/error/business.exception.js';
import { ErrorCode } from '../../common/error/error-code.js';
import { toLocalDateTime } from '../../common/local-date-time.js';
import { type CacheName, ReadCache } from '../../common/read-cache.js';
import { isJavaBlank } from '../../common/spring-compat.js';
import {
  GithubClient,
  GithubHttpError,
} from '../../infra/github/github-client.js';
import { ImageStorage } from '../../infra/storage/image-storage.js';
import { GithubTokenStore } from '../github-token/github-token-store.js';
import type { PostRequest } from './dto/post-request.dto.js';
import type { PostResponse } from './dto/post-response.dto.js';
import {
  BLOG_REPO_NAME,
  commitMessageOrDefault,
  postFileName,
  postPath,
} from './post-github.js';
import { extractImageUrls } from './post-image-urls.js';
import {
  type PostForWrite,
  PostWriteRepository,
} from './post-write.repository.js';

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

// 옛 PostServiceImpl의 글 작성·수정·삭제와 PostProcessingService(응답 뒤 백그라운드 처리), PostImageServiceImpl의 이미지 정리를 옮겼다.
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
    void this.inBackground(saved.postId, '게시물 백그라운드 처리 중 오류', () =>
      this.commitPublished(saved.postId, token, commitMessage, tags),
    );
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

  // 옛 revisePost. 옛 코드의 순서대로 이미지 저장소를 먼저 정리하고(임시 이미지 옮기기, 안 쓰는 이미지 지우기) 그 뒤에 GitHub 토큰을 본다.
  // 그래서 토큰이 없어 실패해도 이미지 저장소의 변경은 남는다(개선 후보 52번). 이미지 지우기의 실패(예: 저장소 주소가 아닌 행)는 그대로 오류다.
  // DB는 토큰 확인 뒤에 한 트랜잭션으로 쓴다. 옛 코드는 태그를 먼저 쓰고 이미지와 토큰을 본 뒤 커밋했다(차이는 계획 문서 6절).
  // 응답의 본문은 이미지를 옮긴 뒤의 것이고, 커밋 메시지는 요청의 값이 아니라 글에 저장돼 있던 값이다(옛 응답이 엔티티에서 만들었다).
  async revisePost(
    githubId: string,
    postId: bigint,
    request: PostRequest,
  ): Promise<PostResponse> {
    const tags = tagsOf(request.tags);
    const post = await this.ownedPost(githubId, postId);
    const { content, imageUrls } = await this.syncImageFiles(
      postId,
      request.content,
    );
    const token = await this.validToken(githubId);

    const revised = await this.posts.revisePost(postId, {
      title: request.title,
      content,
      // 옛 JPA는 제목이나 (옮긴 뒤의) 본문이 바뀐 때만 글을 UPDATE했고, 그 뒤의 쿼리가 부른 변경 검사에서 @PreUpdate가 updated_at을 새로 채워
      // 응답에도 새 시각이 나갔다(Hibernate 6.6.2의 자동 flush 코드로 확인). 태그만 바꾸면 updated_at은 그대로다.
      touchUpdatedAt: request.title !== post.title || content !== post.content,
      tags,
      imageUrls,
    });

    const commitMessage = request.commitMessage ?? null;
    void this.inBackground(postId, '게시물 수정 백그라운드 처리 중 오류', () =>
      this.commitRevised(postId, token, post, commitMessage, tags),
    );
    await this.evictPostCaches();

    return {
      postId: Number(postId),
      authorGithubId: githubId,
      repositoryName: post.repositoryName,
      title: request.title,
      content,
      tags: revised.tags,
      commitMessage: post.commitMessage,
      createdAt: toLocalDateTime(post.createdAt),
      updatedAt: toLocalDateTime(revised.updatedAt),
    };
  }

  // 옛 removePost. 글을 확인한 뒤 무엇을 지우기 전에 GitHub 토큰을 본다. 이미지 파일을 지우고(실패는 경고 로그만 남기고 넘어간다),
  // 글과 딸린 행을 한 트랜잭션으로 지운다. 어느 글에도 이어지지 않은 태그도 모두 지운다.
  async removePost(githubId: string, postId: bigint): Promise<void> {
    const post = await this.ownedPost(githubId, postId);
    const token = await this.validToken(githubId);

    for (const url of await this.posts.findImageUrls(postId)) {
      try {
        await this.storage.deleteByUrl(url);
      } catch (error) {
        this.logger.warn(
          `이미지 삭제 실패, 계속 진행합니다 postId=${postId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    await this.posts.deletePost(postId);

    // 저장소 주인으로 닉네임이 아니라 githubId(g_<숫자>)를 넘긴다. 옛 코드 그대로라 GitHub는 늘 404이고 경고만 남는다(개선 후보 47번).
    void this.inBackground(postId, '게시물 삭제 백그라운드 처리 중 오류', () =>
      this.deleteCommitted(postId, token, githubId, post),
    );
    await this.evictPostCaches();
  }

  // 옛 PostValidator. 글이 없으면 404 P001, 쓴 사람이 아니면 403 C006이다. ADMIN도 남의 글은 고치거나 지울 수 없다(사용자만 비교한다).
  private async ownedPost(
    githubId: string,
    postId: bigint,
  ): Promise<PostForWrite> {
    const post = await this.posts.findForWrite(postId);
    if (post === null) throw new BusinessException(ErrorCode.POST_NOT_FOUND);
    if (post.authorGithubId !== githubId)
      throw new BusinessException(ErrorCode.HANDLE_ACCESS_DENIED);
    return post;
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

  // 응답을 기다리지 않는 백그라운드 처리의 틀이다(옛 @Async와 메서드의 try/catch, 끝난 뒤의 @CacheEvict(postDetail)).
  // 어떤 실패도 밖으로 던지지 않는다(던지면 아무도 받지 않는 거부가 되어 프로세스가 죽는다). 끝나면 성공이든 실패든 그 글의 postDetail을 지운다.
  // 실패는 로그로만 남고 사용자에게는 알려지지 않는다(옛 동작, 개선 후보 49번).
  private async inBackground(
    postId: bigint,
    failure: string,
    work: () => Promise<void>,
  ): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.error(`${failure} postId=${postId}`, stackOf(error));
    }
    try {
      await this.cache.evict('postDetail', String(postId));
    } catch (error) {
      this.logger.error(
        `게시물 백그라운드 처리 뒤 캐시 지우기 실패 postId=${postId}`,
        stackOf(error),
      );
    }
  }

  // 옛 processPostPublishing. 이미지를 글 폴더로 옮기고, 사용자 저장소에 글 파일을 커밋하고, 커밋 기록을 남긴다.
  private async commitPublished(
    postId: bigint,
    token: string,
    commitMessage: string | null,
    tags: readonly string[] | null,
  ): Promise<void> {
    const post = await this.posts.findForSync(postId);
    if (post === null)
      throw new Error(`게시물을 찾을 수 없습니다 id: ${postId}`);
    const content = await this.syncImages(postId, post.content);

    // 저장소 주인은 작성자의 닉네임이다(옛 코드 그대로). 닉네임은 가입 때의 GitHub 아이디라서, 그 뒤 아이디를 바꾼 사용자는 실패한다(개선 후보 47번).
    const owner = post.nickname;
    await this.github.createRepositoryIfNotExists(token, owner, BLOG_REPO_NAME);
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
  }

  // 옛 processPostRevision. 이미지를 다시 맞추고(요청 중에 이미 옮겨서 보통 바뀌는 것이 없다), 새 파일을 커밋하고, 커밋 기록을 남긴다.
  // 새 경로는 DB의 제목과 요청의 태그, 옛 경로는 수정 전 제목과 그때 이어져 있던 태그 이름(빈 이름은 뺀다)으로 만든다.
  // 둘이 다르면 새 파일을 커밋하기 전에 옛 파일을 지운다. 옛 파일이 없으면(404) 그대로 실패해 새 파일도 커밋하지 않는다(개선 후보 53번).
  private async commitRevised(
    postId: bigint,
    token: string,
    before: PostForWrite,
    commitMessage: string | null,
    tags: readonly string[] | null,
  ): Promise<void> {
    const post = await this.posts.findForSync(postId);
    if (post === null)
      throw new Error(`게시물을 찾을 수 없습니다 id: ${postId}`);
    const content = await this.syncImages(postId, post.content);

    const owner = post.nickname;
    await this.github.createRepositoryIfNotExists(token, owner, BLOG_REPO_NAME);
    const path = postPath(postId, post.title, tags);
    const oldPath = postPath(postId, before.title, committedTags(before));
    if (oldPath !== path) {
      await this.github.deleteFile(
        token,
        owner,
        BLOG_REPO_NAME,
        oldPath,
        `Delete(old): ${postFileName(postId, before.title)}`,
      );
    }
    const sha = await this.github.createOrUpdateFile(
      token,
      owner,
      BLOG_REPO_NAME,
      path,
      commitMessageOrDefault(commitMessage, 'Update', tags, post.title),
      content,
    );
    await this.posts.createCommitHistory(
      postId,
      post.repositoryId,
      commitMessage,
      sha,
    );
  }

  // 옛 processPostDeletion. 지운 글의 제목과 태그로 경로를 만들어 GitHub 파일을 지운다. 메시지는 늘 "Delete(old): <파일 이름>"이다.
  // 파일이 없으면(404) 경고만 남긴다. 다른 실패는 inBackground가 오류 로그로 남긴다.
  private async deleteCommitted(
    postId: bigint,
    token: string,
    owner: string,
    before: PostForWrite,
  ): Promise<void> {
    try {
      await this.github.deleteFile(
        token,
        owner,
        BLOG_REPO_NAME,
        postPath(postId, before.title, committedTags(before)),
        `Delete(old): ${postFileName(postId, before.title)}`,
      );
    } catch (error) {
      if (!(error instanceof GithubHttpError && error.status === 404))
        throw error;
      this.logger.warn(
        `GitHub 404 -> 무시 (path=${before.title}, postId=${postId})`,
      );
    }
  }

  // 옛 PostImageServiceImpl.syncImages 전체: 이미지 저장소를 정리한 뒤 바뀐 본문과 이미지 행을 한 트랜잭션으로 쓴다. 바뀐 본문을 돌려준다.
  // 백그라운드 처리가 쓴다. 글 수정은 요청 중에 저장소 쪽(syncImageFiles)만 하고 DB 쓰기는 수정 트랜잭션에 넣는다.
  private async syncImages(postId: bigint, content: string): Promise<string> {
    const synced = await this.syncImageFiles(postId, content);
    await this.posts.saveSyncedImages(
      postId,
      synced.content === content ? null : synced.content,
      synced.imageUrls,
    );
    return synced.content;
  }

  // 옛 syncImages의 이미지 저장소 쪽. 본문의 임시 이미지를 post-images/<글번호>로 옮기고 주소를 바꾼 뒤,
  // 전에 이어 둔 이미지 중 새 본문에 없는 것은 저장소에서 지운다. 바뀐 본문과 그 본문의 이미지 주소(행으로 쓸 것)를 돌려준다.
  // 같은 임시 주소가 본문에 두 번 나오면 두 번째 옮기기가 실패한다(이미 옮겨져 원본이 없다). 옛 코드 그대로다(개선 후보 48번).
  private async syncImageFiles(
    postId: bigint,
    content: string,
  ): Promise<{ content: string; imageUrls: string[] }> {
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
    return { content: synced, imageUrls: current };
  }
}

// 요청 본문은 검사하지 않지만, 배열이 아닌 tags(예: 문자열)는 옛 Jackson이 본문을 읽지 못해 500이었다.
// 문자열을 글자 단위로 쪼개 태그로 만들지 않도록 여기서 막는다(일반 Error는 전역 필터가 500 C004로 바꾼다).
function tagsOf(tags: unknown): string[] | null {
  if (tags == null) return null;
  if (!Array.isArray(tags)) throw new Error('tags는 배열이어야 합니다');
  return tags as string[];
}

// 옛 tagNamesOf: 글에 이어져 있던 태그 이름에서 빈 이름(Java isBlank)을 뺀다. 이미 커밋된 파일의 옛 경로를 만들 때 쓴다.
// 커밋할 때는 요청의 태그를 그대로 썼으므로, 대소문자가 다르거나 첫 태그가 빈 글이면 실제 파일 경로와 어긋난다(개선 후보 53번).
const committedTags = (post: PostForWrite) =>
  post.tagNames.filter((name) => !isJavaBlank(name));

const stackOf = (error: unknown) =>
  error instanceof Error ? error.stack : String(error);
