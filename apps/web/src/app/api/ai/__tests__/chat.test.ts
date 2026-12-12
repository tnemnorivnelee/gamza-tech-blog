import { POST as chatPost } from "@/app/api/ai/chat/route";
import { forwardPostRequest } from "@/app/api/posts/_proxy";

jest.mock("@/app/api/posts/_proxy", () => ({
  forwardPostRequest: jest.fn(),
}));

const forwardPostRequestMock = forwardPostRequest as jest.MockedFunction<typeof forwardPostRequest>;

describe("chat route handler", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it("챗봇 라우트가 백엔드 챗봇 경로로 전달되어야 함", async () => {
    // Given: 챗봇 BFF 라우트로 들어온 POST 요청
    const backendResponse = new Response(JSON.stringify({ content: "답" }), { status: 200 });
    forwardPostRequestMock.mockResolvedValue(backendResponse);
    const request = new Request("http://localhost/api/ai/chat", { method: "POST" });

    // When: 챗봇 라우트 핸들러를 호출하면
    const response = await chatPost(request);

    // Then: 백엔드 챗봇 경로로 프록시하고 응답을 그대로 돌려준다
    expect(forwardPostRequestMock).toHaveBeenCalledWith(request, "/api/v1/ai/chat");
    expect(response).toBe(backendResponse);
  });
});
