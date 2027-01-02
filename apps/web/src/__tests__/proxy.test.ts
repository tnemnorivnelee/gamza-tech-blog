import { NextRequest } from "next/server";
import { buildForwardedRequestHeaders, proxy } from "@/proxy";

// --- 헬퍼 ---

function makeRequest(
  path: string,
  options: { ua?: string; token?: string; refreshToken?: string } = {}
): NextRequest {
  const headers: Record<string, string> = {
    "user-agent": options.ua ?? "Mozilla/5.0",
  };
  const cookies = [
    options.token ? `authorization=${options.token}` : null,
    options.refreshToken ? `refreshToken=${options.refreshToken}` : null,
  ].filter(Boolean);

  if (cookies.length > 0) {
    headers["cookie"] = cookies.join("; ");
  }
  return new NextRequest(`http://localhost${path}`, { headers });
}

// --- 테스트 ---

describe("proxy", () => {
  const originalBaseUrl = process.env.NEXT_PUBLIC_API_BASE_URL;

  beforeEach(() => {
    process.env.NEXT_PUBLIC_API_BASE_URL = "https://api.example.com";
    jest.spyOn(global, "fetch").mockResolvedValue(new Response(null, { status: 401 }));
  });

  afterEach(() => {
    if (originalBaseUrl === undefined) {
      delete process.env.NEXT_PUBLIC_API_BASE_URL;
    } else {
      process.env.NEXT_PUBLIC_API_BASE_URL = originalBaseUrl;
    }
    jest.restoreAllMocks();
  });

  // ── 봇 차단 ────────────────────────────────────────────────

  describe("봇 차단", () => {
    it.each([
      ["AhrefsBot", "AhrefsBot/7.0"],
      ["GPTBot", "GPTBot/1.0"],
      ["ClaudeBot", "ClaudeBot/1.0"],
      ["anthropic-ai", "anthropic-ai/1.0"],
    ])("%s UA는 403을 반환해야 함", async (_, ua) => {
      const req = makeRequest("/", { ua });
      const res = await proxy(req);
      expect(res.status).toBe(403);
    });

    it("일반 브라우저 UA는 차단하지 않아야 함", async () => {
      const req = makeRequest("/", { ua: "Mozilla/5.0 Chrome/120" });
      const res = await proxy(req);
      expect(res.status).not.toBe(403);
    });
  });

  // ── 토큰 재발급 흐름 ────────────────────────────────────────

  describe("토큰 재발급", () => {
    const reissued = [
      "authorization=new_token; Max-Age=3600; Path=/; HttpOnly",
      "refreshToken=new_refresh; Max-Age=2592000; Path=/; HttpOnly",
    ];
    const expired = [
      "authorization=; Max-Age=0; Domain=.example.com; Path=/; HttpOnly",
      "refreshToken=; Max-Age=0; Domain=.example.com; Path=/; HttpOnly",
    ];
    // new Response()는 Set-Cookie를 버릴 수 있어 필요한 부분만 가진 객체로 모킹한다.
    const mockReissue = (status: number, setCookies: string[]) =>
      jest.spyOn(global, "fetch").mockResolvedValue({
        ok: status < 400,
        status,
        headers: { getSetCookie: () => setCookies },
      } as unknown as Response);

    it("액세스 쿠키가 없고 리프레시 쿠키가 있으면 쿠키를 실어 재발급을 요청해야 함", async () => {
      mockReissue(200, reissued);
      await proxy(makeRequest("/", { refreshToken: "refresh-token" }));

      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(global.fetch).toHaveBeenCalledWith("https://api.example.com/api/auth/reissue", {
        method: "POST",
        headers: { cookie: "refreshToken=refresh-token" },
        signal: expect.any(AbortSignal),
      });
    });

    it.each([
      ["두 쿠키가 모두 없으면", {}],
      ["액세스 쿠키만 있으면", { token: "access" }],
      ["두 쿠키가 모두 있으면", { token: "access", refreshToken: "refresh-token" }],
    ])("%s 재발급하지 않아야 함", async (_, cookies) => {
      await proxy(makeRequest("/", cookies));
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("성공하면 새 쿠키 두 개를 응답과 현재 요청에 담고 캐시를 막아야 함", async () => {
      mockReissue(200, reissued);
      const res = await proxy(makeRequest("/", { refreshToken: "refresh-token" }));

      expect(res.headers.get("set-cookie")).toContain("authorization=new_token");
      expect(res.headers.get("set-cookie")).toContain("refreshToken=new_refresh");
      expect(res.headers.get("x-middleware-request-cookie")).toBe(
        "refreshToken=new_refresh; authorization=new_token"
      );
      expect(res.headers.get("cache-control")).toContain("no-store");
      expect(res.headers.get("cache-control")).not.toContain("public");
    });

    it("로그인이 끝났으면(403) 요청은 통과시키고 두 쿠키를 지워야 함", async () => {
      mockReissue(403, expired);
      const res = await proxy(makeRequest("/", { refreshToken: "refresh-token" }));

      expect(res.status).toBe(200);
      expect(res.headers.get("set-cookie")).toContain("refreshToken=; Max-Age=0");
      expect(res.headers.get("x-middleware-override-headers")?.split(",")).not.toContain("cookie");
    });

    it("백엔드 장애(5xx, 네트워크 오류)면 쿠키를 건드리지 않고 통과시켜야 함", async () => {
      mockReissue(500, []);
      const serverError = await proxy(makeRequest("/", { refreshToken: "refresh-token" }));
      jest.spyOn(global, "fetch").mockRejectedValue(new Error("network error"));
      const networkError = await proxy(makeRequest("/", { refreshToken: "refresh-token" }));

      for (const res of [serverError, networkError]) {
        expect(res.status).toBe(200);
        expect(res.headers.get("set-cookie")).toBeNull();
      }
    });

    it("백엔드가 답하지 않으면 3초 뒤 포기하고 쿠키를 둔 채 통과시켜야 함", async () => {
      const controller = new AbortController();
      const timeout = jest.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
      // 끝없이 기다리다가 신호가 오면 끝나는 fetch
      jest
        .spyOn(global, "fetch")
        .mockImplementation(
          (_url, init) =>
            new Promise((_, reject) =>
              init?.signal?.addEventListener("abort", () => reject(new Error("timeout")))
            )
        );

      const pending = proxy(makeRequest("/", { refreshToken: "refresh-token" }));
      controller.abort();
      const res = await pending;

      expect(timeout).toHaveBeenCalledWith(3000);
      expect(res.status).toBe(200);
      expect(res.headers.get("set-cookie")).toBeNull();
    });
  });

  describe("same-request auth propagation", () => {
    it("재발급된 authorization 쿠키를 같은 요청의 forwarded header에도 반영해야 함", () => {
      const oldToken = "old_token";
      const req = makeRequest("/", { token: oldToken, refreshToken: "refresh-token" });

      const headers = buildForwardedRequestHeaders(req, [
        "authorization=new_token; HttpOnly; Path=/",
      ]);

      expect(headers.get("cookie")).toContain("authorization=new_token");
      expect(headers.get("cookie")).toContain("refreshToken=refresh-token");
      expect(headers.get("authorization")).toBe("Bearer new_token");
    });

    it("기존 Authorization 헤더가 있으면 재발급 후에도 유지해야 함", () => {
      const oldToken = "old_token";
      const req = new NextRequest("http://localhost/", {
        headers: {
          "user-agent": "Mozilla/5.0",
          cookie: `authorization=${oldToken}; refreshToken=refresh-token`,
          authorization: "Bearer caller-token",
        },
      });

      const headers = buildForwardedRequestHeaders(req, [
        "authorization=new_token; HttpOnly; Path=/",
      ]);

      expect(headers.get("cookie")).toContain("authorization=new_token");
      expect(headers.get("authorization")).toBe("Bearer caller-token");
    });
  });

  // ── CDN 캐시 헤더 ───────────────────────────────────────────

  describe("페이지 캐시 헤더", () => {
    it("/dashboard는 캐시 헤더를 설정하지 않아야 함", async () => {
      const req = makeRequest("/dashboard");
      const res = await proxy(req);
      expect(res.headers.get("cache-control")).toBeNull();
    });

    it("API 경로는 캐시 헤더를 설정하지 않아야 함", async () => {
      const req = makeRequest("/api/posts");
      const res = await proxy(req);
      expect(res.headers.get("cache-control")).toBeNull();
    });

    it.each([
      ["/", "홈"],
      ["/posts/my-post-slug", "게시글 상세"],
      ["/search", "검색"],
      ["/profile/username", "프로필"],
    ])("%s (%s)는 middleware 단계에서 public 캐시 헤더를 설정하지 않아야 함", async (path) => {
      const req = makeRequest(path);
      const res = await proxy(req);
      expect(res.headers.get("cache-control")).toBeNull();
    });

    it("authorization 쿠키가 있는 공개 페이지도 middleware 단계에서 캐시 헤더를 강제하지 않아야 함", async () => {
      const req = makeRequest("/", { token: "access", refreshToken: "refresh-token" });
      const res = await proxy(req);

      expect(res.headers.get("cache-control")).toBeNull();
    });
  });
});
