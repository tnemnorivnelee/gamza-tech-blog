import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ErrorCode } from '../../common/error/error-code.js';
import { JwtAuthenticationException } from '../../common/error/jwt-authentication.exception.js';
import { resolveAccess } from './access.decorator.js';
import { resolveAccessToken } from './access-token.js';
import type { RequestWithUser } from './current-user.decorator.js';
import { JwtTokenService } from './jwt-token.service.js';

// 가드(Guard)는 컨트롤러가 일하기 전에 요청을 검사해서 통과시키거나 막는다. 프론트의 라우트 가드·미들웨어와 같은 자리다.
// AuthModule이 APP_GUARD로 등록해서 모든 라우트에 걸린다. 생성자의 부품은 Nest가 찾아서 넣어 준다.
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtTokenService,
  ) {}

  // 토큰만 보고 정한다(토큰 찾기 → 서명·만료 → role). Redis와 DB를 보지 않아서, 로그아웃이나 role 변경은 다음 재발급 때 반영된다.
  // 가드는 반드시 throw로 막는다. false를 돌려주면 Nest가 ForbiddenException을 만들고, 우리 필터는 그걸 500으로 바꾼다.
  canActivate(context: ExecutionContext): boolean {
    const access = resolveAccess(
      this.reflector,
      context.getHandler(),
      context.getClass(),
    );
    if (access === 'public') return true;

    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const token = resolveAccessToken(request.headers);
    if (token === null)
      throw new JwtAuthenticationException(ErrorCode.JWT_NOT_FOUND);

    // 서명 오류·만료·형식 오류는 이유를 가리지 않고 400 C005다(옛 동작).
    const user = this.jwt.verifyAccess(token);
    if (user === null)
      throw new JwtAuthenticationException(ErrorCode.INVALID_TYPE_VALUE);

    if (!access.includes(user.role))
      throw new JwtAuthenticationException(ErrorCode.AUTHENTICATION_FAILED);

    request.user = user;
    return true;
  }
}
