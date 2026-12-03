import { Module } from '@nestjs/common';
import { GeminiModule } from '../../infra/gemini/gemini.module.js';
import { RedisModule } from '../../infra/redis/redis.module.js';
import { ChatController } from './chat.controller.js';
import { ChatService } from './chat.service.js';

// 챗봇 기능 하나를 묶는 모듈이다(옛 core/gemini). ChatService가 Gemini 요청(ChatClient)과 Redis 연결을 필요로 해서 두 모듈을 imports에 적는다.
// 연결은 앱에 하나만 만들어지고 토큰 저장소·읽기 캐시와 나눠 쓴다.
@Module({
  imports: [GeminiModule, RedisModule],
  controllers: [ChatController],
  providers: [ChatService],
})
export class ChatModule {}
