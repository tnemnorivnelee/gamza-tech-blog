import { Injectable } from '@nestjs/common';
import { kstWallClockNow } from '../../common/local-date-time.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import type { ProfileFields } from './dto/profile-request.js';
import {
  PROFILE_SELECT,
  toUserProfile,
  type UserProfile,
} from './user-query.repository.js';

// 프로필 완성·수정의 결과다. 서비스가 상태를 BusinessException으로 바꾼다.
// 멤버마다 status 값이 하나라서 TS가 상태를 보고 안의 값을 좁혀 준다.
export type ProfileWriteResult =
  | { readonly status: 'USER_NOT_FOUND' }
  | { readonly status: 'NOT_PRE_REGISTER' }
  | { readonly status: 'UPDATED'; readonly profile: UserProfile };

export type ApproveResult =
  | { readonly status: 'USER_NOT_FOUND' }
  | { readonly status: 'NOT_PENDING' }
  | { readonly status: 'APPROVED' };

// 탈퇴할 사람의 이미지 주소다. 저장소의 파일을 지우는 데 쓴다.
export interface WithdrawalTarget {
  readonly userId: bigint;
  // 그 사람 글의 이미지 주소다. 저장한 순서다.
  readonly postImageUrls: string[];
  // 프로필 이미지가 없으면 null이다(옛 User는 프로필 이미지를 하나만 가진다).
  readonly profileImageUrl: string | null;
}

// 사용자 쓰기의 MySQL 구현이다(옛 UserServiceImpl의 setupUserProfile·updateProfile·withdraw와 AdminUserServiceImpl의 approveUserProfile).
// 로그인과 가드가 쓰는 UserRepository(바꿔 끼우는 인터페이스)에 더하지 않고 따로 둔다: 거기에 더하면 인메모리 가짜도 같이 구현해야 한다.
// Prisma에는 updated_at 자동 갱신이 없어서(옛 JPA 감사 기능 대신) 쓸 때마다 직접 채운다.
@Injectable()
export class UserWriteRepository {
  constructor(private readonly prisma: PrismaService) {}

  // 옛 existsByStudentNumber. 비교는 컬럼의 정렬 규칙을 따른다(옛 JPA의 where student_number = ? 와 같다).
  async existsByStudentNumber(studentNumber: string): Promise<boolean> {
    return (await this.prisma.user.count({ where: { studentNumber } })) > 0;
  }

  // 옛 completeProfile(MapStruct)은 요청의 네 칸을 그대로 덮어쓴다. 이메일이 null이면 있던 이메일도 비운다.
  // 저장하면 role이 PENDING이 된다(옛 user.setUserRole(PENDING)). 가입 전(PRE_REGISTER)일 때만 쓴다:
  // 가드는 토큰의 role만 보므로, 옛 토큰으로 다시 부르면 이미 승인된 사용자가 PENDING으로 되돌아갈 수 있다.
  completeProfile(
    githubId: string,
    fields: ProfileFields,
  ): Promise<ProfileWriteResult> {
    return this.writeProfile(githubId, { ...fields, role: 'PENDING' });
  }

  // 옛 applyProfileUpdates(null은 건너뜀)다. 검사를 거친 값은 null이 아니라서 네 칸을 모두 덮어쓰는 것과 같다.
  updateProfile(
    githubId: string,
    fields: ProfileFields,
  ): Promise<ProfileWriteResult> {
    return this.writeProfile(githubId, fields);
  }

  // 응답의 updatedAt은 **수정 전 값**이다 [추정]. 옛 서비스는 엔티티를 고친 뒤 flush(DB에 쓰기)가 일어나기 전에 응답을 만들었고,
  // updated_at은 flush 때 JPA 감사 기능이 채우므로 응답을 만들 때는 아직 옛 값이었을 것이다. 이메일·학번 등 나머지 칸은 새 값이다.
  // DB에는 새 updated_at이 들어간다.
  private writeProfile(
    githubId: string,
    data: ProfileFields & { role?: 'PENDING' },
  ): Promise<ProfileWriteResult> {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.user.findUnique({
        where: { githubId },
        select: { updatedAt: true, role: true },
      });
      if (!before) return { status: 'USER_NOT_FOUND' };
      if (data.role === 'PENDING' && before.role !== 'PRE_REGISTER')
        return { status: 'NOT_PRE_REGISTER' };
      const row = await tx.user.update({
        where: { githubId },
        data: { ...data, updatedAt: kstWallClockNow() },
        select: PROFILE_SELECT,
      });
      return {
        status: 'UPDATED',
        profile: { ...toUserProfile(row), updatedAt: before.updatedAt },
      };
    });
  }

  // 옛 approveUserProfile: 없으면 404, PENDING이 아니면 거부, 맞으면 USER로 바꾼다.
  async approve(userId: bigint): Promise<ApproveResult> {
    const user = await this.prisma.user.findUnique({
      where: { userId },
      select: { role: true },
    });
    if (!user) return { status: 'USER_NOT_FOUND' };
    if (user.role !== 'PENDING') return { status: 'NOT_PENDING' };
    await this.prisma.user.update({
      where: { userId },
      data: { role: 'USER', updatedAt: kstWallClockNow() },
    });
    return { status: 'APPROVED' };
  }

  // 없으면 null이다. 사용자 번호를 여기서 정해 두고 withdraw에 넘긴다: Prisma는 where의 undefined 조건을 건너뛰어서
  // 번호 없이 deleteMany를 부르면 표 전체를 지운다.
  async findForWithdraw(githubId: string): Promise<WithdrawalTarget | null> {
    const user = await this.prisma.user.findUnique({
      where: { githubId },
      select: {
        userId: true,
        profileImages: { select: { profileImageUrl: true }, take: 1 },
      },
    });
    if (user === null) return null;
    const images = await this.prisma.postImage.findMany({
      where: { post: { userId: user.userId } },
      select: { imageUrl: true },
      orderBy: { postImageId: 'asc' },
    });
    return {
      userId: user.userId,
      postImageUrls: images.map((image) => image.imageUrl),
      profileImageUrl: user.profileImages[0]?.profileImageUrl ?? null,
    };
  }

  // 옛 withdraw의 DB 쓰기를 한 트랜잭션으로 한다. 옛 JPA는 User와 Post의 cascade = ALL로 딸린 행을 지웠지만 DB의 외래키는
  // "딸린 행이 있으면 막는" 규칙이라(commit_history만 CASCADE) 자식부터 직접 지우고 사용자 행은 마지막에 지운다.
  // 옛 User의 연쇄 목록: 글·댓글·좋아요·저장소 정보·프로젝트·프로필 이미지·GitHub 토큰. **자기소개는 목록에 없다.**
  // 자기소개가 있으면 마지막 user 삭제가 외래키에 걸려 던지고, 한 트랜잭션이라 앞의 삭제도 모두 되돌아간다(옛 서버도 실패했을 것이다. 개선 후보 56번).
  // 이 오류를 BusinessException으로 바꾸지 않는다: 옛 처리기에는 외래키 오류 전용 처리가 없어 500 C004였다.
  // 댓글은 그 사람 글의 댓글과 그 사람이 쓴 댓글에서 시작해 답글을 한 층씩 따라 내려간 뒤 가장 깊은 층부터 지운다
  // (deletePost, CommentRepository.deleteComment와 같은 방식이다).
  // 끝으로 어느 글에도 이어지지 않은 태그를 **전부** 지운다(옛 deleteOrphanTags).
  async withdraw(userId: bigint): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const posts = await tx.post.findMany({
        where: { userId },
        select: { postId: true },
      });
      const postIds = posts.map((post) => post.postId);
      await tx.postImage.deleteMany({ where: { postId: { in: postIds } } });

      const ofUser = [{ postId: { in: postIds } }, { userId }];
      const comments = await tx.comment.findMany({
        where: { OR: ofUser },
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

      await tx.like.deleteMany({ where: { OR: ofUser } });
      await tx.postTag.deleteMany({ where: { postId: { in: postIds } } });
      // 커밋 기록은 외래키가 CASCADE라 글과 함께 지워진다.
      await tx.post.deleteMany({ where: { userId } });
      await tx.project.deleteMany({ where: { ownerId: userId } });
      await tx.profileImage.deleteMany({ where: { userId } });
      await tx.githubOauthToken.deleteMany({ where: { userId } });
      await tx.repository.deleteMany({ where: { userId } });
      await tx.user.delete({ where: { userId } });
      await tx.tag.deleteMany({ where: { postTags: { none: {} } } });
    });
  }
}
