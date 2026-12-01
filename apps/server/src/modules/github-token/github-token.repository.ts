import { Injectable } from '@nestjs/common';
import { kstWallClockNow } from '../../common/local-date-time.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';

// 암호화한 GitHub 토큰 행의 MySQL 구현이다(옛 GithubOAuthTokenDaoImpl의 표 접근). 여기는 암호문 문자열만 다룬다. 암호화와 복호화는 EncryptedGithubTokenStore가 한다.
// 사용자당 한 행이다(user_id가 유일). 같은 사용자가 거의 동시에 두 번 로그인하면 두 번째 INSERT가 유일 제약에 걸려 던질 수 있다.
// 옛 JPA의 조회 뒤 저장도 같았고, 호출하는 쪽이 실패를 로그만 남기므로 그대로 둔다(나중 로그인이 덮어쓴다).
@Injectable()
export class GithubTokenRepository {
  constructor(private readonly prisma: PrismaService) {}

  // 사용자의 행을 만들거나 덮어쓴다. 사용자가 없으면 던진다(옛 userValidator와 같다).
  async upsert(githubId: string, encryptedAccessToken: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { githubId },
      select: { userId: true },
    });
    if (!user) {
      throw new Error(
        `사용자를 찾을 수 없어 GitHub 토큰을 저장하지 못했습니다 githubId=${githubId}`,
      );
    }
    const now = kstWallClockNow();
    await this.prisma.githubOauthToken.upsert({
      where: { userId: user.userId },
      create: {
        userId: user.userId,
        encryptedAccessToken,
        createdAt: now,
        updatedAt: now,
      },
      update: { encryptedAccessToken, updatedAt: now },
    });
  }

  // 암호문을 꺼낸다. 사용자가 없거나 저장된 행이 없으면 null이다.
  async findEncrypted(githubId: string): Promise<string | null> {
    const row = await this.prisma.githubOauthToken.findFirst({
      where: { user: { githubId } },
      select: { encryptedAccessToken: true },
    });
    return row?.encryptedAccessToken ?? null;
  }
}
