/** @jest-environment node */
import { createUserServiceServer } from "@/features/user/services/userService.server";
import { GET } from "../route";

jest.mock("@/features/user/services/userService.server", () => ({
  createUserServiceServer: jest.fn(),
}));

describe("GET /api/users/me", () => {
  it("role과 프로필 조회에 같은 3초 제한을 걸어야 함", async () => {
    const timeout = jest.spyOn(AbortSignal, "timeout");
    const getUserRole = jest.fn().mockResolvedValue("USER");
    const getProfile = jest.fn().mockResolvedValue({ nickname: "tester" });
    (createUserServiceServer as jest.Mock).mockReturnValue({ getUserRole, getProfile });

    const response = await GET();

    expect(await response.json()).toEqual({ role: "USER", profile: { nickname: "tester" } });
    expect(timeout).toHaveBeenCalledTimes(1);
    expect(timeout).toHaveBeenCalledWith(3000);
    const options = { cache: "no-store", signal: timeout.mock.results[0].value };
    expect(getUserRole).toHaveBeenCalledWith(options);
    expect(getProfile).toHaveBeenCalledWith(options);
  });
});
