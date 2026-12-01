import { Injectable } from '@nestjs/common';
import { kstWallClockNow } from '../../common/local-date-time.js';
import type { Prisma } from '../../infra/prisma/generated/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { BLOG_REPO_NAME } from './post-github.js';

// 글 작성 요청에서 저장소가 쓰는 값이다. 요청 본문은 검사하지 않으므로 타입이 틀린 값(예: 제목이 숫자)은 Prisma가 거부한다(500).
export interface NewPost {
  readonly title: string;
  readonly content: string;
  readonly commitMessage: string | null;
  readonly tags: readonly string[] | null;
}

// 방금 저장한 글이다. tags는 DB에 이어진 태그의 이름이다(요청에 적은 글자가 아니라 찾은 태그의 이름, 이은 순서).
export interface SavedPost {
  readonly postId: bigint;
  readonly repositoryName: string;
  readonly tags: string[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

// 글 수정·삭제가 맨 먼저 읽는 글이다. tagNames는 이어진 태그의 이름이고 이은 순서다(빈 이름도 그대로).
export interface PostForWrite {
  readonly authorGithubId: string;
  readonly title: string;
  readonly content: string;
  readonly commitMessage: string | null;
  readonly repositoryName: string;
  readonly tagNames: string[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

// 글 수정에서 저장소가 쓰는 값이다. content는 이미지를 옮긴 뒤의 본문, imageUrls는 그 본문의 이미지 주소(행으로 쓸 것)다.
// touchUpdatedAt은 제목이나 본문이 바뀌었을 때만 true다(옛 JPA는 값이 바뀐 엔티티만 저장하고 그때 updated_at도 바꿨다).
export interface PostRevision {
  readonly title: string;
  readonly content: string;
  readonly touchUpdatedAt: boolean;
  readonly tags: readonly string[] | null;
  readonly imageUrls: readonly string[];
}

// 고친 뒤의 태그 이름(이은 순서)과 글의 updated_at이다.
export interface RevisedPost {
  readonly tags: string[];
  readonly updatedAt: Date;
}

// 응답 뒤 백그라운드 처리가 읽는 글이다. 저장소 주인(owner)은 작성자의 닉네임이다(옛 post.getUser().getNickname()).
export interface PostForSync {
  readonly content: string;
  readonly title: string;
  readonly repositoryId: bigint;
  readonly nickname: string;
}

// 글 쓰기의 MySQL 구현이다(옛 PostRepository·GitHubRepoRepository·PostTagUtil·PostImageRepository·CommitHistoryRepository의 쓰기).
// Prisma는 이런 *.repository.ts에서만 import한다.
@Injectable()
export class PostWriteRepository {
  constructor(private readonly prisma: PrismaService) {}

  // 옛 publishPost의 트랜잭션: 저장소 행이 없으면 만들고(ensureRepo), 글을 저장하고, 태그를 잇는다(syncPostTags).
  // 하나라도 실패하면 전부 되돌린다. 로그인한 사용자라 사용자 행은 있다고 본다(없으면 던진다).
  async createPost(githubId: string, post: NewPost): Promise<SavedPost> {
    return this.prisma.$transaction(async (tx) => {
      const now = kstWallClockNow();
      const user = await tx.user.findUniqueOrThrow({
        where: { githubId },
        select: { userId: true },
      });
      // 주소의 주인 자리에 GitHub 아이디가 아니라 githubId(g_<숫자>)가 들어간다. 옛 코드 그대로다(개선 후보 47번).
      const repository =
        (await tx.repository.findUnique({ where: { userId: user.userId } })) ??
        (await tx.repository.create({
          data: {
            name: BLOG_REPO_NAME,
            githubUrl: `https://github.com/${githubId}/${BLOG_REPO_NAME}`,
            userId: user.userId,
            createdAt: now,
            updatedAt: now,
          },
        }));
      const created = await tx.post.create({
        data: {
          title: post.title,
          content: post.content,
          commitMessage: post.commitMessage,
          repositoryId: repository.repositoryId,
          userId: user.userId,
          createdAt: now,
          updatedAt: now,
        },
      });

      const tagNames = await linkTags(tx, created.postId, post.tags, now);

      return {
        postId: created.postId,
        repositoryName: repository.name,
        tags: tagNames,
        createdAt: created.createdAt,
        updatedAt: created.updatedAt,
      };
    });
  }

  // 글이 없으면 null이다. 태그는 이은 순서로 읽는다(옛 post.getPostTags()는 ORDER BY 없이 읽어 MySQL이 기본 키 순서로 줬을 것이다 [추정]).
  async findForWrite(postId: bigint): Promise<PostForWrite | null> {
    const post = await this.prisma.post.findUnique({
      where: { postId },
      select: {
        title: true,
        content: true,
        commitMessage: true,
        createdAt: true,
        updatedAt: true,
        user: { select: { githubId: true } },
        repository: { select: { name: true } },
        postTags: {
          select: { tag: { select: { tagName: true } } },
          orderBy: { postTagId: 'asc' },
        },
      },
    });
    if (post === null) return null;
    return {
      authorGithubId: post.user.githubId,
      title: post.title,
      content: post.content,
      commitMessage: post.commitMessage,
      repositoryName: post.repository.name,
      tagNames: post.postTags.map((row) => row.tag.tagName),
      createdAt: post.createdAt,
      updatedAt: post.updatedAt,
    };
  }

  // 옛 revisePost의 DB 쓰기를 한 트랜잭션으로 한다: 태그를 다시 잇고(syncPostTags), 이미지 행을 바꾸고(syncDatabaseRecords), 제목·본문을 쓴다.
  // 순서는 옛 실패 순서를 따른다: 태그·이미지 행은 그 자리에서 INSERT됐고, 글의 UPDATE는 커밋할 때 나갔다.
  // 안 쓰게 된 태그는 지우지 않는다(옛 수정은 deleteOrphanTags를 부르지 않았다, 개선 후보 54번). 커밋 메시지도 바꾸지 않는다.
  async revisePost(
    postId: bigint,
    revision: PostRevision,
  ): Promise<RevisedPost> {
    return this.prisma.$transaction(async (tx) => {
      const now = kstWallClockNow();
      await tx.postTag.deleteMany({ where: { postId } });
      const tags = await linkTags(tx, postId, revision.tags, now);
      await tx.postImage.deleteMany({ where: { postId } });
      await tx.postImage.createMany({
        data: revision.imageUrls.map((imageUrl) => ({
          imageUrl,
          postId,
          createdAt: now,
          updatedAt: now,
        })),
      });
      // 요청을 검사하지 않아 제목이 빠질 수 있다. 옛 JPA는 빠진 제목을 null로 써서 NOT NULL에 걸려 500이었는데,
      // Prisma의 update는 undefined인 칸을 "바꾸지 않음"으로 건너뛰어 성공해 버린다. 그래서 여기서 던져 전체를 되돌린다(500).
      if (revision.title == null) throw new Error('글 제목이 없습니다');
      const updated = await tx.post.update({
        where: { postId },
        data: {
          title: revision.title,
          content: revision.content,
          ...(revision.touchUpdatedAt ? { updatedAt: now } : {}),
        },
        select: { updatedAt: true },
      });
      return { tags, updatedAt: updated.updatedAt };
    });
  }

  // 옛 removePost의 DB 쓰기를 한 트랜잭션으로 한다. 옛 JPA는 cascade = ALL로 딸린 행을 지웠지만 DB의 외래키는
  // "딸린 행이 있으면 막는" 규칙이라 자식부터 직접 지운다. 커밋 기록만은 외래키가 CASCADE라 글과 함께 지워진다(옛 코드는 따로 지웠다).
  // 댓글은 그 글의 댓글 전부에서 시작해 답글을 한 층씩 따라 내려간 뒤 가장 깊은 층부터 지운다(옛 Comment.replies의 cascade와 같다).
  // 끝으로 어느 글에도 이어지지 않은 태그를 **전부** 지운다(이 글의 태그만이 아니다. 옛 deleteOrphanTags).
  async deletePost(postId: bigint): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.postImage.deleteMany({ where: { postId } });

      const comments = await tx.comment.findMany({
        where: { postId },
        select: { commentId: true },
      });
      const levels: bigint[][] = [comments.map((row) => row.commentId)];
      for (;;) {
        const children = await tx.comment.findMany({
          where: { parentCommentId: { in: levels[levels.length - 1] } },
          select: { commentId: true },
        });
        if (children.length === 0) break;
        levels.push(children.map((child) => child.commentId));
      }
      for (const level of levels.toReversed())
        await tx.comment.deleteMany({ where: { commentId: { in: level } } });

      await tx.like.deleteMany({ where: { postId } });
      await tx.postTag.deleteMany({ where: { postId } });
      await tx.post.delete({ where: { postId } });
      await tx.tag.deleteMany({ where: { postTags: { none: {} } } });
    });
  }

  // 글이 이미 지워졌으면 null이다.
  async findForSync(postId: bigint): Promise<PostForSync | null> {
    const post = await this.prisma.post.findUnique({
      where: { postId },
      select: {
        content: true,
        title: true,
        repositoryId: true,
        user: { select: { nickname: true } },
      },
    });
    if (post === null) return null;
    return {
      content: post.content,
      title: post.title,
      repositoryId: post.repositoryId,
      nickname: post.user.nickname,
    };
  }

  // 그 글의 이미지 주소다. 저장한 순서(옛 findAllByPostOrderById)다.
  async findImageUrls(postId: bigint): Promise<string[]> {
    const rows = await this.prisma.postImage.findMany({
      where: { postId },
      select: { imageUrl: true },
      orderBy: { postImageId: 'asc' },
    });
    return rows.map((row) => row.imageUrl);
  }

  // 옛 syncImages가 바꾼 본문과 syncDatabaseRecords의 행 교체를 한 트랜잭션으로 쓴다.
  // changedContent는 본문이 바뀌었을 때만 준다(옛 JPA는 값이 바뀐 엔티티만 저장하고 그때 updated_at도 바꿨다). null이면 글은 그대로다.
  // 이미지 행은 늘 전부 지우고 새로 만든다(중복 주소도 그대로).
  async saveSyncedImages(
    postId: bigint,
    changedContent: string | null,
    imageUrls: readonly string[],
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const now = kstWallClockNow();
      if (changedContent !== null) {
        await tx.post.update({
          where: { postId },
          data: { content: changedContent, updatedAt: now },
        });
      }
      await tx.postImage.deleteMany({ where: { postId } });
      await tx.postImage.createMany({
        data: imageUrls.map((imageUrl) => ({
          imageUrl,
          postId,
          createdAt: now,
          updatedAt: now,
        })),
      });
    });
  }

  // 옛 registerCommitHistory: 커밋 메시지는 GitHub에 보낸 메시지가 아니라 요청에 적힌 값이다(없으면 null, 개선 후보 49번).
  async createCommitHistory(
    postId: bigint,
    repositoryId: bigint,
    commitMessage: string | null,
    commitSha: string,
  ): Promise<void> {
    const now = kstWallClockNow();
    await this.prisma.commitHistory.create({
      data: {
        postId,
        repositoryId,
        commitMessage,
        commitSha,
        createdAt: now,
        updatedAt: now,
      },
    });
  }
}

// 옛 syncPostTags의 잇기: 같은 글자는 한 번만(Java의 distinct, 대소문자 구분), 이름으로 태그를 찾고 없으면 만든다.
// 찾기는 DB의 정렬 규칙(utf8mb4_0900_ai_ci)이 대소문자를 가리지 않아서 "spring"으로 "Spring" 태그를 찾는다.
// 그래서 ["Spring", "spring"]은 같은 태그를 두 번 잇는다(옛 동작 그대로, 개선 후보 51번). 이은 태그의 이름을 이은 순서로 돌려준다.
// 글 작성과 글 수정이 같은 옛 함수를 불렀으므로 여기서도 하나를 같이 쓴다.
async function linkTags(
  tx: Prisma.TransactionClient,
  postId: bigint,
  names: readonly string[] | null,
  now: Date,
): Promise<string[]> {
  const tagNames: string[] = [];
  for (const name of new Set(names ?? [])) {
    const tag =
      (await tx.tag.findUnique({ where: { tagName: name } })) ??
      (await tx.tag.create({
        data: { tagName: name, createdAt: now, updatedAt: now },
      }));
    await tx.postTag.create({
      data: { postId, tagId: tag.tagId, createdAt: now, updatedAt: now },
    });
    tagNames.push(tag.tagName);
  }
  return tagNames;
}
