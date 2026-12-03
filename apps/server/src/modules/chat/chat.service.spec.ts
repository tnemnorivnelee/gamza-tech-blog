import { ConfigService } from '@nestjs/config';
import { BusinessException } from '../../common/error/business.exception.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { ChatClient } from '../../infra/gemini/chat-client.js';
import { FakeRedis } from '../../../test/support/fake-redis.js';
import { BLOG_BRIEF, SYSTEM_INSTRUCTION } from './chatbot-prompt.js';
import { ChatService } from './chat.service.js';

// 옛 GamzaChatService.buildUserMessage의 텍스트 블록이다(끝의 줄바꿈 포함). 구현과 따로 글자 그대로 적어 둔다.
const userText = (message: string) =>
  `아래는 GamzaTechBlog 소개 및 기능 요약이다. 이를 근거로 질문에 답해라.\n불필요한 소개 반복은 피하고, 모르면 모른다고 답하라.\n\n[블로그 요약]\n${BLOG_BRIEF}\n\n[사용자 질문]\n${message}\n`;

// 옛 캐시 키: gzb:chat:cache:v1: + SHA-256(system + "\n---\n" + user)의 URL-safe Base64(패딩 없음).
// 아래 값은 TS 코드와 따로, 옛 yml과 Java 텍스트 블록의 글자로 파이썬에서 계산했다.
const KEY_OF_ANNYEONG =
  'gzb:chat:cache:v1:qOQvMFhzHit8lpo393uOsdTvmXTiZ4sWfX_X2aBGl14';
const KEY_OF_PERCENT =
  'gzb:chat:cache:v1:uUrGhxXM1fxVf8BX9fwrROAsd64D8kzcaZOJPLlR0ME';

function create(ttlSeconds?: number) {
  const client = {
    generateTextWithSystem:
      vi.fn<(system: string, user: string) => Promise<string>>(),
  } satisfies ChatClient;
  const redis = new FakeRedis();
  const config = new ConfigService<EnvironmentVariables, true>(
    ttlSeconds === undefined ? {} : { CHATBOT_CACHE_TTL_SECONDS: ttlSeconds },
  );
  const service = new ChatService(client, redis.asRedis(), config);
  return { service, client, redis };
}

describe('ChatService.getReply', () => {
  describe('요청 글 다듬기', () => {
    // 옛 서비스의 방어 검사다(컨트롤러의 @Valid와 겹치지만 비용 보호용). 일반 Error라서 전역 필터가 500 C004로 바꾼다.
    it.each(['', '   ', '　', ' \n'])(
      'isBlank인 글(%j)은 Gemini를 부르지 않고 일반 오류로 거부한다',
      async (message) => {
        const { service, client } = create();

        const rejected = service.getReply(message);

        await expect(rejected).rejects.toThrow(
          '메시지는 비어 있을 수 없습니다.',
        );
        await expect(rejected).rejects.not.toBeInstanceOf(BusinessException);
        expect(client.generateTextWithSystem).not.toHaveBeenCalled();
      },
    );

    // 줄바꿈 없는 공백(NBSP)은 isBlank가 아니라서 통과하고, strip도 지우지 않는다.
    it('NBSP뿐인 글은 거부하지 않는다', async () => {
      const { service, client } = create();
      client.generateTextWithSystem.mockResolvedValue('답');

      await service.getReply(' ');

      expect(client.generateTextWithSystem).toHaveBeenCalledWith(
        SYSTEM_INSTRUCTION,
        userText(' '),
      );
    });

    it('2001자는 일반 오류로 거부하고, 2000자는 통과한다', async () => {
      const { service, client } = create();
      client.generateTextWithSystem.mockResolvedValue('답');

      await expect(service.getReply('가'.repeat(2001))).rejects.toThrow(
        '길이가 너무 깁니다.',
      );
      expect(client.generateTextWithSystem).not.toHaveBeenCalled();

      await service.getReply('가'.repeat(2000));
      expect(client.generateTextWithSystem).toHaveBeenCalledTimes(1);
    });

    // 길이는 strip 전의 글로 잰다(옛 userMsg.length() > 2000이 strip보다 먼저다).
    it('앞뒤 공백까지 합쳐 2001자면 strip하면 2000자여도 거부한다', async () => {
      const { service, client } = create();

      await expect(service.getReply(`${'가'.repeat(2000)} `)).rejects.toThrow(
        '길이가 너무 깁니다.',
      );
      expect(client.generateTextWithSystem).not.toHaveBeenCalled();
    });

    // Java String.strip(): Character.isWhitespace인 글자(전각 공백 포함)를 앞뒤에서 지운다.
    it('앞뒤 공백(전각 포함)을 지우고 보낸다', async () => {
      const { service, client } = create();
      client.generateTextWithSystem.mockResolvedValue('답');

      await service.getReply(' 　안녕\n ');

      expect(client.generateTextWithSystem).toHaveBeenCalledWith(
        SYSTEM_INSTRUCTION,
        userText('안녕'),
      );
    });
  });

  describe('Gemini 호출', () => {
    it('시스템 지시문과 질문 문장을 보내고 받은 글을 content로 돌려준다', async () => {
      const { service, client } = create();
      client.generateTextWithSystem.mockResolvedValue('반갑습니다');

      const reply = await service.getReply('안녕');

      expect(reply).toEqual({ content: '반갑습니다' });
      expect(client.generateTextWithSystem).toHaveBeenCalledWith(
        SYSTEM_INSTRUCTION,
        userText('안녕'),
      );
    });

    // 옛 formatted는 받은 글 안의 %s, %d를 다시 풀어 쓰지 않는다.
    it('질문 안의 % 서식 글자는 그대로 보낸다', async () => {
      const { service, client } = create();
      client.generateTextWithSystem.mockResolvedValue('답');

      await service.getReply('What is 100% sure? %s %d');

      expect(client.generateTextWithSystem).toHaveBeenCalledWith(
        SYSTEM_INSTRUCTION,
        userText('What is 100% sure? %s %d'),
      );
    });

    it('Gemini 호출이 실패하면 그 오류를 그대로 던지고 캐시에 쓰지 않는다', async () => {
      const { service, client, redis } = create(60);
      client.generateTextWithSystem.mockRejectedValue(new Error('Gemini 실패'));

      await expect(service.getReply('안녕')).rejects.toThrow('Gemini 실패');
      expect(redis.set).not.toHaveBeenCalled();
    });
  });

  describe('응답 캐시 (옛 cacheTtlSeconds)', () => {
    // 옛 master의 설정값이 0이라 기본은 꺼져 있다. 꺼져 있으면 Redis를 건드리지 않는다.
    it.each([undefined, 0])(
      '만료가 %s이면 Redis를 읽지도 쓰지도 않는다',
      async (ttl) => {
        const { service, client, redis } = create(ttl);
        client.generateTextWithSystem.mockResolvedValue('답');

        await service.getReply('안녕');

        expect(redis.get).not.toHaveBeenCalled();
        expect(redis.set).not.toHaveBeenCalled();
      },
    );

    it('없으면 Gemini를 부르고, 옛 키와 만료(초)로 저장한다', async () => {
      const { service, client, redis } = create(300);
      client.generateTextWithSystem.mockResolvedValue('반갑습니다');

      const reply = await service.getReply('안녕');

      expect(reply).toEqual({ content: '반갑습니다' });
      expect(redis.get).toHaveBeenCalledWith(KEY_OF_ANNYEONG);
      expect(redis.set).toHaveBeenCalledWith(
        KEY_OF_ANNYEONG,
        '반갑습니다',
        'EX',
        300,
      );
      expect(redis.ttls.get(KEY_OF_ANNYEONG)).toBe(300);
    });

    it('있으면 Gemini를 부르지 않고 저장된 글을 돌려준다', async () => {
      const { service, client, redis } = create(300);
      redis.values.set(KEY_OF_ANNYEONG, '저장된 답');

      const reply = await service.getReply('안녕');

      expect(reply).toEqual({ content: '저장된 답' });
      expect(client.generateTextWithSystem).not.toHaveBeenCalled();
      expect(redis.set).not.toHaveBeenCalled();
    });

    // 옛 cached != null && !cached.isBlank(): 공백뿐인 값은 없는 것으로 보고 다시 만들어 덮어쓴다.
    it('저장된 값이 공백뿐이면 없는 것으로 보고 다시 만든다', async () => {
      const { service, client, redis } = create(300);
      redis.values.set(KEY_OF_ANNYEONG, ' \n ');
      client.generateTextWithSystem.mockResolvedValue('새 답');

      const reply = await service.getReply('안녕');

      expect(reply).toEqual({ content: '새 답' });
      expect(redis.values.get(KEY_OF_ANNYEONG)).toBe('새 답');
    });

    // 키는 strip한 글로 만든다. 같은 질문은 앞뒤 공백이 달라도 같은 키다.
    it('앞뒤 공백만 다른 질문은 같은 키를 쓴다', async () => {
      const { service, client, redis } = create(300);
      client.generateTextWithSystem.mockResolvedValue('답');

      await service.getReply('  안녕\n');
      await service.getReply('안녕');

      expect(redis.get).toHaveBeenNthCalledWith(1, KEY_OF_ANNYEONG);
      expect(redis.get).toHaveBeenNthCalledWith(2, KEY_OF_ANNYEONG);
      expect(client.generateTextWithSystem).toHaveBeenCalledTimes(1);
    });

    it('질문이 다르면 키도 다르다(% 글자가 있어도 같은 방식)', async () => {
      const { service, client, redis } = create(300);
      client.generateTextWithSystem.mockResolvedValue('답');

      await service.getReply('What is 100% sure? %s %d');

      expect(redis.get).toHaveBeenCalledWith(KEY_OF_PERCENT);
    });

    // 옛 코드는 DataAccessException만 잡았다(읽기는 없는 것으로, 쓰기는 무시). Redis가 느려도 챗봇은 답한다.
    it('Redis 읽기가 실패하면 없는 것으로 보고 Gemini를 부른다', async () => {
      const { service, client, redis } = create(300);
      redis.get.mockRejectedValueOnce(new Error('Redis 끊김'));
      client.generateTextWithSystem.mockResolvedValue('답');

      await expect(service.getReply('안녕')).resolves.toEqual({
        content: '답',
      });
    });

    it('Redis 쓰기가 실패해도 받은 답을 돌려준다', async () => {
      const { service, client, redis } = create(300);
      redis.set.mockRejectedValueOnce(new Error('Redis 끊김'));
      client.generateTextWithSystem.mockResolvedValue('답');

      await expect(service.getReply('안녕')).resolves.toEqual({
        content: '답',
      });
    });
  });
});
