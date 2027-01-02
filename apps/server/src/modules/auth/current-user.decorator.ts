import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { AccessClaims } from './jwt-token.service.js';

// 가드가 액세스 토큰에 담긴 값을 request.user에 붙여 둔다. 공개 라우트에서는 붙지 않는다.
// DB에서 읽은 값이 아니라서 이메일 같은 나머지 정보는 없다.
export type RequestWithUser = Request & { user?: AccessClaims };

// 컨트롤러 메서드의 인자에 @CurrentUser() user: AccessClaims 처럼 쓰면 request.user가 들어온다.
// 옛 @CurrentUser(@AuthenticationPrincipal)와 같은 역할이다.
export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext) =>
    context.switchToHttp().getRequest<RequestWithUser>().user,
);
