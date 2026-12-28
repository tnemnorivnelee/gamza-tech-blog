/** @jest-environment node */
import { relaySetCookies } from "@/lib/relaySetCookies";
import { cookies } from "next/headers";

jest.mock("server-only", () => ({}), { virtual: true });
jest.mock("next/headers", () => ({ cookies: jest.fn() }));

describe("relaySetCookies", () => {
  const set = jest.fn();

  beforeEach(() => {
    set.mockClear();
    (cookies as jest.Mock).mockResolvedValue({ set });
  });

  it("백엔드가 준 쿠키를 Domain 등 속성까지 그대로 옮겨야 함", async () => {
    const headers = new Headers();
    headers.append(
      "Set-Cookie",
      "authorization=; Max-Age=0; Domain=.example.com; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax"
    );
    headers.append(
      "Set-Cookie",
      "refreshToken=; Max-Age=0; Domain=.example.com; Path=/; HttpOnly; Secure; SameSite=None"
    );

    await relaySetCookies(headers);

    const common = {
      value: "",
      maxAge: 0,
      domain: ".example.com",
      path: "/",
      httpOnly: true,
      secure: true,
    };
    expect(set.mock.calls.map(([cookie]) => cookie)).toEqual([
      expect.objectContaining({ ...common, name: "authorization", sameSite: "lax" }),
      expect.objectContaining({ ...common, name: "refreshToken", sameSite: "none" }),
    ]);
  });

  it("값이 있는 쿠키는 값과 수명을 그대로 옮겨야 함", async () => {
    await relaySetCookies(new Headers({ "Set-Cookie": "authorization=a.b.c; Max-Age=60; Path=/" }));
    expect(set).toHaveBeenCalledWith({
      name: "authorization",
      value: "a.b.c",
      maxAge: 60,
      path: "/",
    });
  });

  it("Set-Cookie가 없으면 아무것도 바꾸지 않아야 함", async () => {
    await relaySetCookies(new Headers());
    expect(set).not.toHaveBeenCalled();
  });
});
