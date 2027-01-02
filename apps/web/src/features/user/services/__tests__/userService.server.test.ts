import { createUserServiceServer } from "@/features/user/services/userService.server";
import { relaySetCookies } from "@/lib/relaySetCookies";
import { createBackendApiClient } from "@/lib/serverApiClient";

jest.mock("server-only", () => ({}), { virtual: true });
jest.mock("@/lib/relaySetCookies", () => ({ relaySetCookies: jest.fn() }));
jest.mock("@/lib/serverApiClient", () => ({ createBackendApiClient: jest.fn() }));

describe("createUserServiceServer의 쿠키 전달", () => {
  const headers = new Headers();
  const mockApi = (api: object) => (createBackendApiClient as jest.Mock).mockReturnValue(api);

  beforeEach(() => jest.clearAllMocks());

  it("가입 완료: 프로필을 돌려주고 백엔드의 만료 쿠키를 전달해야 함", async () => {
    const profile = { nickname: "tester", role: "PENDING" };
    mockApi({
      completeProfileRaw: jest.fn().mockResolvedValue({
        raw: { headers },
        value: () => Promise.resolve({ data: profile }),
      }),
    });

    const result = await createUserServiceServer().updateProfileInSignup({
      email: "test@example.com",
      studentNumber: "20250001",
      gamjaBatch: 4,
      position: "FRONTEND",
    });

    expect(result).toEqual(profile);
    expect(relaySetCookies).toHaveBeenCalledWith(headers);
  });

  it("탈퇴: 백엔드의 만료 쿠키를 전달해야 함", async () => {
    mockApi({ withdrawRaw: jest.fn().mockResolvedValue({ raw: { headers } }) });
    await createUserServiceServer().withdrawAccount();
    expect(relaySetCookies).toHaveBeenCalledWith(headers);
  });
});
