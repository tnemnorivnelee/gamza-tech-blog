import { createHash, randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import type { ChatClient } from '../../infra/gemini/chat-client.js';
import { SYSTEM_INSTRUCTION, userMessageOf } from './chatbot-prompt.js';
import { ChatService } from './chat.service.js';

// 진짜 Redis로 하는 시험이다. 한글 답이 그대로 저장되는지, 만료(TTL)가 실제로 걸리는지, 두 번째 호출이 적중하는지는 가짜로는 증명할 수 없다.
// 접속 정보는 앱과 같은 환경변수를 읽고, 없으면 로컬 Compose 주소(127.0.0.1:6379)를 쓴다(read-cache.redis.spec.ts와 같다).
const options = {
  host: process.env.REDIS_HOST || '127.0.0.1',
  port: Number(process.env.REDIS_PORT) || 6379,
  password: process.env.REDIS_PASSWORD || undefined,
};

async function canConnect(): Promise<boolean> {
  const probe = new Redis({
    ...options,
    lazyConnect: true,
    retryStrategy: () => null,
    maxRetriesPerRequest: 0,
  });
  probe.on('error', () => {}); // 연결 실패는 결과(false)로만 쓴다.
  try {
    await probe.connect();
    await probe.ping();
    return true;
  } catch {
    return false;
  } finally {
    probe.disconnect();
  }
}

const reachable = await canConnect();
// 로컬에는 Redis가 없을 수 있어 건너뛴다. CI에는 서비스 컨테이너가 항상 있어야 하므로 건너뛰지 않고 실패시킨다.
if (!reachable && process.env.CI) {
  throw new Error(
    'CI인데 Redis에 연결할 수 없습니다. .github/workflows/ci.yml의 services.redis를 확인하세요.',
  );
}

describe.skipIf(!reachable)('ChatService 응답 캐시 (진짜 Redis)', () => {
  let redis: Redis;
  // 시험이 만든 키. 끝나면 이 키만 지운다. 개발용 Redis에는 로그인 토큰도 있어서 SCAN이나 FLUSH는 쓰지 않는다.
  const created: string[] = [];

  beforeAll(() => {
    redis = new Redis({ ...options, maxRetriesPerRequest: 1 });
  });

  afterEach(async () => {
    if (created.length > 0) await redis.del(...created.splice(0));
  });

  afterAll(async () => {
    await redis.quit();
  });

  // 질문마다 UUID가 들어 있어 시험끼리, 그리고 개발 서버가 쓰는 키와 겹치지 않는다.
  // 키를 계산하는 방식(옛 gzb:chat:cache:v1: + SHA-256 URL-safe Base64)은 서비스 시험이 따로 고정한다. 여기서는 같은 방식으로 다시 계산해 지울 키를 찾는다.
  function create(ttlSeconds: number) {
    const question = `chat-test-${randomUUID()}`;
    const key =
      'gzb:chat:cache:v1:' +
      createHash('sha256')
        .update(
          `${SYSTEM_INSTRUCTION}\n---\n${userMessageOf(question)}`,
          'utf8',
        )
        .digest('base64url');
    created.push(key);
    const client = {
      generateTextWithSystem:
        vi.fn<(system: string, user: string) => Promise<string>>(),
    } satisfies ChatClient;
    const service = new ChatService(
      client,
      redis,
      new ConfigService<EnvironmentVariables, true>({
        CHATBOT_CACHE_TTL_SECONDS: ttlSeconds,
      }),
    );
    return { service, client, question, key };
  }

  it('답을 한글 그대로 저장하고 만료를 걸고, 같은 질문에는 Gemini를 다시 부르지 않는다', async () => {
    const { service, client, question, key } = create(300);
    const answer = '안녕하세요!\n감자 기술 블로그입니다. 😀';
    client.generateTextWithSystem.mockResolvedValue(answer);

    const first = await service.getReply(question);
    const second = await service.getReply(question);

    expect(first).toEqual({ content: answer });
    expect(second).toEqual({ content: answer });
    expect(client.generateTextWithSystem).toHaveBeenCalledTimes(1);
    expect(await redis.get(key)).toBe(answer);
    // 남은 수명이 설정값 근처인지 본다(시험이 도는 사이 몇 초는 흐를 수 있다).
    const ttl = await redis.ttl(key);
    expect(ttl).toBeGreaterThan(290);
    expect(ttl).toBeLessThanOrEqual(300);
  });

  it('만료가 0이면 Redis에 아무것도 쓰지 않는다', async () => {
    const { service, client, question, key } = create(0);
    client.generateTextWithSystem.mockResolvedValue('답');

    await service.getReply(question);
    await service.getReply(question);

    expect(client.generateTextWithSystem).toHaveBeenCalledTimes(2);
    expect(await redis.exists(key)).toBe(0);
  });
});
