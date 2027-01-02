import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// 알려진 악성 크롤러 / 불필요한 봇 UA 패턴
const BLOCKED_BOT_PATTERNS = [
  /AhrefsBot/i,
  /SemrushBot/i,
  /DotBot/i,
  /MJ12bot/i,
  /BLEXBot/i,
  /DataForSeoBot/i,
  /PetalBot/i,
  /Bytespider/i,
  /GPTBot/i,
  /ClaudeBot/i,
  /anthropic-ai/i,
  /CCBot/i,
  /ChatGPT-User/i,
  /cohere-ai/i,
];

// 백엔드가 멈춰도 페이지는 열려야 한다. 백엔드의 Redis 제한(1초)보다 길고, 같은 토큰을 다시 받아 주는 10초보다 짧아야 한다.
const REISSUE_TIMEOUT_MS = 3000;

/**
 * 백엔드에 토큰 재발급을 요청하고 응답의 Set-Cookie 헤더 배열을 반환합니다.
 *
 * 성공하면 새 토큰 두 개, 로그인이 끝났으면(403) 두 쿠키를 지우는 값이 옵니다.
 * 네트워크 오류, 시간 초과, 5xx처럼 Set-Cookie가 없으면 빈 배열이고, 쿠키는 그대로 남아 다음 요청에서 다시 시도합니다.
 */
async function reissueToken(request: NextRequest): Promise<string[]> {
  const backendUrl = process.env.NEXT_PUBLIC_API_BASE_URL;
  if (!backendUrl) return [];

  try {
    const res = await fetch(`${backendUrl}/api/auth/reissue`, {
      method: "POST",
      headers: { cookie: request.headers.get("cookie") ?? "" },
      signal: AbortSignal.timeout(REISSUE_TIMEOUT_MS),
    });
    return res.headers.getSetCookie();
  } catch {
    return [];
  }
}

type SetCookieMutation = {
  name: string;
  value: string;
  shouldDelete: boolean;
};

function parseSetCookieMutation(setCookie: string): SetCookieMutation | null {
  const [nameValue, ...attributes] = setCookie.split(";");
  const separatorIndex = nameValue.indexOf("=");

  if (separatorIndex === -1) return null;

  const name = nameValue.slice(0, separatorIndex).trim();
  const value = nameValue.slice(separatorIndex + 1).trim();

  if (!name) return null;

  const normalizedAttributes = attributes.map((attribute) => attribute.trim());
  const maxAgeAttribute = normalizedAttributes.find((attribute) =>
    attribute.toLowerCase().startsWith("max-age=")
  );
  const expiresAttribute = normalizedAttributes.find((attribute) =>
    attribute.toLowerCase().startsWith("expires=")
  );
  const maxAge = maxAgeAttribute
    ? Number.parseInt(maxAgeAttribute.slice("max-age=".length), 10)
    : null;
  const expiresAt = expiresAttribute
    ? Date.parse(expiresAttribute.slice("expires=".length))
    : Number.NaN;
  const shouldDelete =
    value === "" ||
    (maxAge !== null && Number.isFinite(maxAge) && maxAge <= 0) ||
    (!Number.isNaN(expiresAt) && expiresAt <= Date.now());

  return { name, value, shouldDelete };
}

export function buildForwardedRequestHeaders(request: NextRequest, setCookies: string[]): Headers {
  const forwardedHeaders = new Headers(request.headers);
  const requestCookies = new Map(
    request.cookies.getAll().map((cookie) => [cookie.name, cookie.value])
  );

  for (const setCookie of setCookies) {
    const mutation = parseSetCookieMutation(setCookie);
    if (!mutation) continue;

    if (mutation.shouldDelete) {
      requestCookies.delete(mutation.name);
      continue;
    }

    requestCookies.set(mutation.name, mutation.value);
  }

  if (requestCookies.size > 0) {
    forwardedHeaders.set(
      "cookie",
      Array.from(requestCookies.entries())
        .map(([name, value]) => `${name}=${value}`)
        .join("; ")
    );
  } else {
    forwardedHeaders.delete("cookie");
  }

  const refreshedAccessToken = requestCookies.get("authorization");
  if (!request.headers.has("authorization")) {
    if (refreshedAccessToken) {
      forwardedHeaders.set("authorization", `Bearer ${refreshedAccessToken}`);
    } else {
      forwardedHeaders.delete("authorization");
    }
  }

  return forwardedHeaders;
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const userAgent = request.headers.get("user-agent") ?? "";

  // 1. 악성/AI 크롤러 차단
  const isBlockedBot = BLOCKED_BOT_PATTERNS.some((pattern) => pattern.test(userAgent));
  if (isBlockedBot) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  // 2. 토큰 재발급. 액세스 쿠키는 토큰과 함께 만료되므로, 쿠키가 없으면 만료된 것이다.
  // 동시에 여러 요청이 재발급을 불러도 백엔드가 10초 동안 같은 토큰을 돌려준다.
  if (!request.cookies.has("authorization") && request.cookies.has("refreshToken")) {
    const newSetCookies = await reissueToken(request);

    if (newSetCookies.length > 0) {
      // 새 쿠키를 응답에 포함하고 현재 요청에도 반영하여
      // 같은 요청 내 Server Component / Route Handler와 auth 상태를 일치시킴
      const response = NextResponse.next({
        request: {
          headers: buildForwardedRequestHeaders(request, newSetCookies),
        },
      });
      // Set-Cookie가 포함된 응답은 CDN에 캐시되면 안 됨 (타 사용자에게 쿠키 전달 위험)
      response.headers.set("Cache-Control", "private, no-store, no-cache, must-revalidate");
      for (const cookie of newSetCookies) {
        response.headers.append("Set-Cookie", cookie);
      }
      return response;
    }
  }

  // 3. API 경로는 캐시 없이 통과
  if (pathname.startsWith("/api/")) {
    return NextResponse.next();
  }

  // 4. 일반 페이지는 downstream 응답의 성공/실패를 알 수 없으므로
  // middleware 단계에서 public 캐시 헤더를 강제하지 않는다.
  return NextResponse.next();
}

export const config = {
  matcher: [
    /*
     * 다음 경로를 제외한 모든 요청에 미들웨어 적용:
     * - _next/static (정적 파일)
     * - _next/image (이미지 최적화)
     * - favicon, robots, sitemap 등 공개 파일
     */
    "/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico|woff|woff2)).*)",
  ],
};
