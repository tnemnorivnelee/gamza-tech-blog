import type { CookieOptions, Response } from 'express';
import type { JwtTokenService } from './jwt-token.service.js';
import type { IssuedTokens } from './token-store.js';

// 옛 CookieUtils와 같은 속성이다. 쿠키 속성은 만들 때와 지울 때가 같아야 브라우저가 같은 쿠키로 보고 지운다.
// Secure는 항상 켠다(로컬 http://localhost에서도 옛 동작 그대로). domain이 undefined이면 Domain 속성이 빠진다.
const ACCESS_COOKIE = 'authorization';
const REFRESH_COOKIE = 'refreshToken';

// 자바스크립트가 못 읽는다(HttpOnly). 프론트도 Next 서버에서만 읽는다. 다른 사이트에서 오는 요청에는 보내지 않는다(Lax).
const accessCookieOptions = (domain?: string): CookieOptions => ({
  domain,
  path: '/',
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
});

// 자바스크립트가 못 읽는다(HttpOnly). 프론트와 API 도메인이 달라도 보내려고 None이다.
const refreshCookieOptions = (domain?: string): CookieOptions => ({
  domain,
  path: '/',
  httpOnly: true,
  secure: true,
  sameSite: 'none',
});

// 액세스 쿠키를 토큰보다 이만큼 먼저 없앤다. 브라우저는 쿠키를 받은 때부터 세어서 응답이 오는 시간만큼 늦게 지우고, 요청이 가는 동안에도 토큰이 만료될 수 있다.
// 쿠키가 먼저 없어지면 프론트(proxy.ts)가 만료된 토큰을 보내지 않고 재발급부터 받는다.
const ACCESS_COOKIE_MARGIN_SECONDS = 10;

// 로그인과 재발급이 같이 쓴다. 쿠키의 수명은 담긴 토큰의 남은 수명이고, 액세스 쿠키만 조금 짧다.
// res.cookie는 Set-Cookie 헤더를 붙인다. Express의 maxAge는 밀리초이고 헤더에는 초(Max-Age)로 나간다.
export function setAuthCookies(
  res: Response,
  jwt: JwtTokenService,
  { accessToken, refreshToken }: IssuedTokens,
  domain?: string,
): void {
  res.cookie(ACCESS_COOKIE, accessToken, {
    ...accessCookieOptions(domain),
    maxAge:
      Math.max(
        jwt.remainingSeconds(accessToken) - ACCESS_COOKIE_MARGIN_SECONDS,
        0,
      ) * 1000,
  });
  res.cookie(REFRESH_COOKIE, refreshToken, {
    ...refreshCookieOptions(domain),
    maxAge: jwt.remainingSeconds(refreshToken) * 1000,
  });
}

// 액세스 쿠키만 Max-Age=0으로 만료시킨다. 로그인은 그대로라서 프론트가 다음 요청에서 재발급을 받는다.
// 토큰에 담긴 role이 옛 값이 됐을 때 쓴다. res.clearCookie는 Express 5에서 maxAge를 무시하고 Expires만 보내서(옛 서버는 Max-Age=0) 쓰지 않았다.
export function expireAccessCookie(res: Response, domain?: string): void {
  res.cookie(ACCESS_COOKIE, '', { ...accessCookieOptions(domain), maxAge: 0 });
}

// 두 쿠키를 모두 만료시킨다(로그인이 끝났을 때).
export function expireAuthCookies(res: Response, domain?: string): void {
  expireAccessCookie(res, domain);
  res.cookie(REFRESH_COOKIE, '', {
    ...refreshCookieOptions(domain),
    maxAge: 0,
  });
}
