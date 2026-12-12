import { ChatMessageRequest, ChatMessageResponse } from "@/generated/api";

export const chatBotService = {
  async sendMessage(message: string): Promise<ChatMessageResponse> {
    const chatRequest: ChatMessageRequest = { message };

    // 같은 출처의 라우트 핸들러를 부른다. 챗봇은 공개 API라서 토큰을 붙이지 않는다.
    const response = await fetch("/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(chatRequest),
    });

    if (!response.ok) {
      throw new Error(`Failed to send chat message (status ${response.status}).`);
    }

    return (await response.json()) as ChatMessageResponse;
  },
};
