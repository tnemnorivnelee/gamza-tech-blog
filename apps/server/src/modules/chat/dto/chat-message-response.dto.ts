import { ApiPropertyOptional } from '@nestjs/swagger';

// 챗봇의 답이다. 이름은 옛 OpenAPI 스키마 이름 그대로다.
// 옛 컨트롤러는 ResponseDto로 감싸지 않고 이 객체를 그대로 돌려줬다(프론트 계약의 chat 응답).
export class ChatMessageResponse {
  @ApiPropertyOptional({ type: 'string' })
  content!: string;
}
