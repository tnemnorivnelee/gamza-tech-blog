import { Module } from '@nestjs/common';
import { ChatClient } from './chat-client.js';
import { FetchGeminiClient } from './fetch-gemini-client.js';

// Gemini에 보내는 요청(ChatClient)만 내주는 모듈이다. { provide: ChatClient, useClass }는 "ChatClient를 달라는 곳에는 FetchGeminiClient를 넣어 준다"는 뜻이다.
// 설정값(키, 모델)은 전역 ConfigModule에서 받는다. 시험은 overrideProvider로 가짜를 끼운다.
@Module({
  providers: [{ provide: ChatClient, useClass: FetchGeminiClient }],
  exports: [ChatClient],
})
export class GeminiModule {}
