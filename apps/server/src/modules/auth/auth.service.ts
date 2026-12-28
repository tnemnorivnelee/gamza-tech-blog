import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BusinessException } from '../../common/error/business.exception.js';
import { ErrorCode } from '../../common/error/error-code.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { type User, UserRepository } from '../user/user.repository.js';
import { type AccessClaims, JwtTokenService } from './jwt-token.service.js';
import { type IssuedTokens, TokenStore } from './token-store.js';

@Injectable()
export class AuthService {
  // Nest의 로그 도구. 출력 앞에 클래스 이름이 붙는다.
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly jwt: JwtTokenService,
    private readonly tokenStore: TokenStore,
    private readonly users: UserRepository,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  // 새 로그인을 시작하고 첫 토큰 한 쌍을 만든다. 리프레시 토큰의 마감은 여기서 한 번만 정한다.
  async startLogin({
    githubId,
    role,
  }: Pick<User, 'githubId' | 'role'>): Promise<IssuedTokens> {
    const ttl = this.config.get('REFRESH_TOKEN_TTL_SECONDS', { infer: true });
    const sid = randomUUID();
    const jti = randomUUID();
    const exp = Math.floor(Date.now() / 1000) + ttl;
    await this.tokenStore.startLogin(githubId, sid, jti, ttl);
    return {
      accessToken: this.jwt.createAccessToken({ githubId, role, sid }),
      refreshToken: this.jwt.createRefreshToken({ githubId, sid, jti, exp }),
    };
  }

  // 두 토큰을 모두 새 값으로 바꾼다. 쓸 수 없는 토큰이면 이유를 가리지 않고 403 J004다.
  // 새 토큰을 먼저 만들어 저장소에 넘기고, 저장소가 그 토큰을 쓸지 앞선 요청의 결과를 줄지 한 번에 정한다.
  async reissue(refreshToken: string): Promise<IssuedTokens> {
    const claims = this.jwt.verifyRefresh(refreshToken);
    if (claims === null) throw new BusinessException(ErrorCode.JWT_NOT_FOUND);
    const { githubId, sid, jti, exp } = claims;

    // role은 여기서만 DB에서 읽는다. 탈퇴한 사용자는 더 받을 수 없다.
    const user = await this.users.findByGithubId(githubId);
    if (user === undefined) {
      await this.tokenStore.endLogin(githubId, sid);
      throw new BusinessException(ErrorCode.JWT_NOT_FOUND);
    }

    const nextJti = randomUUID();
    const result = await this.tokenStore.rotate({
      githubId,
      sid,
      usedJti: jti,
      nextJti,
      tokens: {
        accessToken: this.jwt.createAccessToken({
          githubId,
          role: user.role,
          sid,
        }),
        refreshToken: this.jwt.createRefreshToken({
          githubId,
          sid,
          jti: nextJti,
          exp,
        }),
      },
    });
    if (result === 'reused')
      this.logger.warn(
        `이미 쓴 리프레시 토큰이 다시 와서 로그인을 끝냄 githubId=${githubId}`,
      );
    if (result === 'missing' || result === 'reused')
      throw new BusinessException(ErrorCode.JWT_NOT_FOUND);
    return result;
  }

  // 이 기기의 로그인만 끝낸다. 이미 나간 액세스 토큰은 만료될 때까지 통한다(backend-plan.md 6절).
  async logout({ githubId, sid }: AccessClaims): Promise<void> {
    await this.tokenStore.endLogin(githubId, sid);
  }
}
