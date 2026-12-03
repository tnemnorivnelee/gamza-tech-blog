import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { isJavaBlank, javaStrip } from '../../common/spring-compat.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { ChatClient } from '../../infra/gemini/chat-client.js';
import { MAX_MESSAGE_LENGTH } from './dto/chat-message-request.dto.js';
import type { ChatMessageResponse } from './dto/chat-message-response.dto.js';
import { SYSTEM_INSTRUCTION, userMessageOf } from './chatbot-prompt.js';

// 옛 GamzaChatService의 캐시 키 접두사다. Redis에 이 이름으로 저장한다(읽기 캐시의 cache:<이름>:와 다르다).
const CACHE_PREFIX = 'gzb:chat:cache:v1:';

// 옛 GamzaChatService.getReply다. 질문을 다듬어 Gemini에 묻고, 설정이 켜져 있으면(만료 > 0) 답을 Redis에 저장해 같은 질문에는 Gemini를 다시 부르지 않는다.
// 프론트로 치면 같은 질문의 답을 기억해 두는 서버 쪽 메모이제이션이다.
// 이 클래스의 오류는 모두 일반 Error다(전역 필터가 500 C004로 바꾼다). 요청 모양 검사(400)는 컨트롤러가 먼저 한다.
@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    private readonly client: ChatClient,
    private readonly redis: Redis,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  async getReply(message: string): Promise<ChatMessageResponse> {
    // 옛 방어 검사(컨트롤러 @Valid와 겹치지만 비용 보호용). isBlank와 trim 기준이 달라서 전각 공백뿐인 글은 컨트롤러를 지나 여기서 걸린다.
    // 길이는 strip 전의 글로 잰다.
    if (isJavaBlank(message))
      throw new Error('메시지는 비어 있을 수 없습니다.');
    if (message.length > MAX_MESSAGE_LENGTH)
      throw new Error('길이가 너무 깁니다.');

    const user = userMessageOf(javaStrip(message));
    const ttlSeconds = this.config.get('CHATBOT_CACHE_TTL_SECONDS', {
      infer: true,
    });

    if (ttlSeconds > 0) {
      const key = cacheKeyOf(`${SYSTEM_INSTRUCTION}\n---\n${user}`);
      const cached = await this.readCache(key);
      // 공백뿐인 값은 없는 것으로 본다(옛 cached.isBlank()).
      if (cached !== null && !isJavaBlank(cached)) return { content: cached };
      const generated = await this.client.generateTextWithSystem(
        SYSTEM_INSTRUCTION,
        user,
      );
      await this.writeCache(key, generated, ttlSeconds);
      return { content: generated };
    }

    return {
      content: await this.client.generateTextWithSystem(
        SYSTEM_INSTRUCTION,
        user,
      ),
    };
  }

  // 옛 코드는 DataAccessException(Redis 오류)을 삼켰다: 읽기 실패는 "없음", 쓰기 실패는 무시. 캐시가 죽어도 챗봇은 답한다.
  // 삼키는 대신 경고는 남긴다(옛 코드는 아무것도 남기지 않았다). 오류 내용에는 값이 들어 있지 않다.
  private async readCache(key: string): Promise<string | null> {
    try {
      return await this.redis.get(key);
    } catch (error) {
      this.logger.warn(`챗봇 캐시 읽기 실패(무시): ${reasonOf(error)}`);
      return null;
    }
  }

  private async writeCache(
    key: string,
    value: string,
    ttlSeconds: number,
  ): Promise<void> {
    try {
      await this.redis.set(key, value, 'EX', ttlSeconds);
    } catch (error) {
      this.logger.warn(`챗봇 캐시 쓰기 실패(무시): ${reasonOf(error)}`);
    }
  }
}

// SHA-256 해시를 URL-safe Base64(패딩 없음)로 적는다(옛 Base64.getUrlEncoder().withoutPadding()). Node의 base64url이 같다.
const cacheKeyOf = (text: string) =>
  CACHE_PREFIX + createHash('sha256').update(text, 'utf8').digest('base64url');

const reasonOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
