import { forwardPostRequest } from "../../posts/_proxy";

// 브라우저가 백엔드를 직접 부르면 CORS가 필요하다. 백엔드에는 CORS를 켜지 않고 Next 서버가 대신 부른다.
export async function POST(request: Request) {
  return forwardPostRequest(request, "/api/v1/ai/chat");
}
