import type { IncomingHttpHeaders } from 'node:http';
import { Controller, Headers, Post, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation } from '@nestjs/swagger';
import type { Response } from 'express';
import { ResponseDto } from '../../common/dto/response.dto.js';
import { OkOf, OkString } from '../../common/swagger/api-decorators.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { BusinessException } from '../../common/error/business.exception.js';
import { Public, Roles } from './access.decorator.js';
import {
  expireAuthCookies,
  setAccessTokenCookie,
  setRefreshTokenCookie,
} from './auth-cookie.js';
import { AuthService } from './auth.service.js';
import { resolveRefreshToken } from './cookie-header.js';
import { CurrentUser } from './current-user.decorator.js';
import { AccessTokenResponse } from './dto/access-token-response.dto.js';
import { type AccessClaims, JwtTokenService } from './jwt-token.service.js';
import type { IssuedTokens } from './token-store.js';

// @Controller: 이 클래스의 메서드들이 /api/auth 아래 라우트가 된다(프론트의 라우트 파일과 비슷하다).
@Controller('api/auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly jwt: JwtTokenService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  // @Public: 가드가 토큰을 검사하지 않는다(옛 JwtSkipPathMatcher). 리프레시 쿠키가 신분증 역할을 한다.
  // @Headers(): 요청 헤더 전체를 인자로 받는다. @Res({ passthrough: true })는 쿠키 같은 응답 헤더만 만지고,
  // 본문은 아래에서 return하는 값을 Nest가 보내게 둔다(passthrough가 없으면 직접 res.json()을 불러야 한다).
  @ApiOperation({ summary: '토큰 재발급' })
  @Public()
  @Post('reissue')
  @OkOf(AccessTokenResponse)
  async reissue(
    @Headers() headers: IncomingHttpHeaders,
    @Res({ passthrough: true }) res: Response,
  ) {
    const refreshToken = resolveRefreshToken(headers);
    // HTTP는 200이고 본문의 status만 401이다(옛 동작). Set-Cookie도 없다. 프론트는 쿠키가 내려와야 성공으로 본다.
    if (refreshToken === null)
      return ResponseDto.of<AccessTokenResponse>(
        '리프레시 토큰이 없습니다.',
        undefined,
        401,
      );

    const domain = this.config.get('COOKIE_DOMAIN', { infer: true });
    let tokens: IssuedTokens;
    try {
      tokens = await this.auth.reissue(refreshToken);
    } catch (error) {
      // 더 쓸 수 없는 토큰이면 쿠키도 지운다. 남겨 두면 프론트가 요청마다 재발급을 다시 시도한다.
      // Redis·DB 장애(다른 예외)는 로그인이 끝난 것이 아니므로 쿠키를 건드리지 않는다.
      if (error instanceof BusinessException) expireAuthCookies(res, domain);
      throw error;
    }
    const { accessToken } = tokens;
    setAccessTokenCookie(
      res,
      accessToken,
      this.jwt.remainingSeconds(accessToken),
      domain,
    );
    setRefreshTokenCookie(
      res,
      tokens.refreshToken,
      this.jwt.remainingSeconds(tokens.refreshToken),
      domain,
    );
    return ResponseDto.of('토큰 재발급 성공', { authorization: accessToken });
  }

  // 가입 중이거나 승인을 기다리는 사용자도 로그아웃할 수 있다. 가드가 request.user를 붙여 두고, @CurrentUser()가 꺼낸다.
  @ApiOperation({ summary: '로그아웃' })
  @Roles('USER', 'PRE_REGISTER', 'PENDING', 'ADMIN')
  @Post('me/logout')
  @OkString()
  async logout(
    @CurrentUser() user: AccessClaims,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.auth.logout(user.sid);
    expireAuthCookies(res, this.config.get('COOKIE_DOMAIN', { infer: true }));
    return ResponseDto.of('로그아웃되었습니다.');
  }
}
