import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import type { UserRole } from '../user/user.repository.js';

// 모든 토큰의 sub(발급처 표시)가 이 고정 문자열이다(옛 JwtProvider와 같다).
const TOKEN_SUBJECT = 'GamjaTech';

// 승인 대기 사용자의 액세스 토큰 수명(초). 승인은 관리자가 하므로 그 사용자에게 새 토큰을 바로 줄 수 없다.
// 짧게 주면 곧 재발급을 거치면서 DB의 새 role을 받는다.
const PENDING_ACCESS_TTL_SECONDS = 60;

const ROLES: readonly unknown[] = [
  'ADMIN',
  'USER',
  'PRE_REGISTER',
  'PENDING',
] satisfies UserRole[];
const isUserRole = (value: unknown): value is UserRole => ROLES.includes(value);

// 액세스 토큰에 담는 값. 서명만 되고 암호화되지 않아 누구나 읽을 수 있으므로 개인정보는 넣지 않는다.
export interface AccessClaims {
  readonly githubId: string;
  readonly role: UserRole;
  readonly sid: string; // 로그인 번호. 로그아웃이 어느 로그인을 끝낼지 안다.
}

export interface RefreshClaims {
  readonly githubId: string;
  readonly sid: string;
  readonly jti: string; // 이 토큰의 번호
  readonly exp: number; // 마감(초). 재발급이 그대로 물려준다.
}

// @Injectable: Nest가 이 클래스를 만들어 필요한 곳에 넣어 준다(의존성 주입).
// 생성자의 타입(JwtService, ConfigService)을 보고 알아서 넣어 주므로 new로 직접 만들지 않는다.
// 두 토큰은 같은 키로 서명하므로 type으로 구분한다. 없으면 30일짜리 리프레시 토큰이 액세스 토큰 자리에서도 통한다.
@Injectable()
export class JwtTokenService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  createAccessToken({ githubId, role, sid }: AccessClaims): string {
    const ttl = this.config.get('ACCESS_TOKEN_TTL_SECONDS', { infer: true });
    // expiresIn은 숫자면 초다(숫자 문자열은 밀리초로 읽힌다). jwtid는 토큰마다 다른 발급 번호다.
    return this.jwt.sign(
      { type: 'access', githubId, role, sid },
      {
        subject: TOKEN_SUBJECT,
        jwtid: randomUUID(),
        expiresIn:
          role === 'PENDING' ? Math.min(ttl, PENDING_ACCESS_TTL_SECONDS) : ttl,
      },
    );
  }

  // 수명이 아니라 마감 시각(exp)을 받는다. 재발급해도 마감이 늘어나지 않게 하려는 것이다.
  createRefreshToken({ githubId, sid, jti, exp }: RefreshClaims): string {
    return this.jwt.sign(
      { type: 'refresh', githubId, sid, exp },
      { subject: TOKEN_SUBJECT, jwtid: jti },
    );
  }

  // 진짜이고 만료 전인 액세스 토큰이면 담긴 값을, 아니면 null을 돌려준다. 실패 이유는 나누지 않는다(옛 validateAccessToken).
  verifyAccess(token: string): AccessClaims | null {
    const { githubId, role, sid } = this.verify(token, 'access') ?? {};
    return typeof githubId === 'string' &&
      isUserRole(role) &&
      typeof sid === 'string'
      ? { githubId, role, sid }
      : null;
  }

  verifyRefresh(token: string): RefreshClaims | null {
    const { githubId, sid, jti, exp } = this.verify(token, 'refresh') ?? {};
    return typeof githubId === 'string' &&
      typeof sid === 'string' &&
      typeof jti === 'string' &&
      typeof exp === 'number'
      ? { githubId, sid, jti, exp }
      : null;
  }

  // 우리가 방금 만든 토큰의 남은 수명(초, 버림). 쿠키의 Max-Age로 쓴다.
  // 버림이라 쿠키가 토큰보다 늦게 사라지지 않는다. 프론트는 쿠키가 없어진 것을 보고 재발급한다.
  remainingSeconds(token: string): number {
    const { exp } = this.jwt.decode<{ exp: number }>(token);
    return Math.max(Math.floor(exp - Date.now() / 1000), 0);
  }

  // 서명이 틀리거나 만료되면 jwt.verify가 예외를 던진다. catch가 null로 바꾼다.
  private verify(
    token: string,
    type: 'access' | 'refresh',
  ): Record<string, unknown> | null {
    try {
      const payload = this.jwt.verify<Record<string, unknown>>(token, {
        algorithms: ['HS256'],
      });
      // 서명이 맞아도 exp가 없는 토큰은 통과하므로 직접 확인한다.
      return payload.type === type && typeof payload.exp === 'number'
        ? payload
        : null;
    } catch {
      return null;
    }
  }
}
