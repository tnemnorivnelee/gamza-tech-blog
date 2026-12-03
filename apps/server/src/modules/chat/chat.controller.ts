import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { Public } from '../auth/access.decorator.js';
import {
  ChatMessageRequest,
  validateChatMessageRequest,
} from './dto/chat-message-request.dto.js';
import { ChatMessageResponse } from './dto/chat-message-response.dto.js';
import { ChatService } from './chat.service.js';

// @Controller: 이 클래스의 메서드들이 /api/v1/ai 아래 라우트가 된다.
@Controller('api/v1/ai')
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  // 공개 경로다(@Public: 토큰을 읽지 않는다). POST인데도 로그인이 필요 없다(옛 SecurityConfig, 접근 규칙 표의 chat).
  // 요청 내용은 서비스에 가기 전에 검사한다(옛 @Valid): 위반하면 400 C001이다.
  // 응답은 ResponseDto로 감싸지 않고 {content}만 돌려준다(옛 컨트롤러가 ResponseEntity<ChatMessageResponse>를 그대로 돌려줬다).
  // 그래서 @Ok* 데코레이터(껍데기를 씌운 문서)를 쓰지 않고, 상태 200과 응답 모양을 직접 적는다(Nest의 POST 기본은 201이다).
  @ApiOperation({ summary: '챗봇' })
  @Public()
  @Post('chat')
  @HttpCode(HttpStatus.OK)
  @ApiBody({ type: ChatMessageRequest })
  @ApiOkResponse({ type: ChatMessageResponse })
  chat(@Body() body: ChatMessageRequest): Promise<ChatMessageResponse> {
    validateChatMessageRequest(body);
    return this.chatService.getReply(body.message);
  }
}
