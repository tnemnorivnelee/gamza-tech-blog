import "server-only";

import { cookies } from "next/headers";
import { NextResponse } from "next/server";

/**
 * 백엔드 응답의 Set-Cookie를 브라우저로 전달합니다. (Server Action, Route Handler 전용)
 *
 * 서버에서 보낸 fetch의 Set-Cookie는 브라우저에 자동으로 닿지 않습니다. 쿠키를 지울 때도
 * 만들 때와 같은 Domain이 필요하므로, 백엔드가 준 속성을 그대로 옮깁니다.
 */
export async function relaySetCookies(backendHeaders: Headers): Promise<void> {
  const cookieStore = await cookies();
  for (const cookie of new NextResponse(null, { headers: backendHeaders }).cookies.getAll()) {
    // Next의 파서는 빈 값과 Max-Age=0을 버린다. 값이 없으면 삭제하라는 뜻이므로 다시 채운다.
    cookieStore.set(cookie.value ? cookie : { ...cookie, value: "", maxAge: 0 });
  }
}
