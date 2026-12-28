import { Injectable } from '@nestjs/common';
import { Redis } from 'ioredis';
import {
  type IssuedTokens,
  ROTATE_GRACE_SECONDS,
  type RotateRequest,
  type RotateResult,
  TokenStore,
} from './token-store.js';

const LOGIN_PREFIX = 'login:'; // login:<sid> → 지금 유효한 리프레시 토큰 번호
const ROTATED_PREFIX = 'rotated:'; // rotated:<옛 번호> → 그때 내준 토큰(JSON)

// Lua는 Redis 안에서 도는 작은 스크립트다. 스크립트 하나가 명령 하나로 처리되어 중간에 다른 요청이 끼어들 수 없다.
// "지금 유효한 토큰인가?"와 "교체"를 따로 보내면 동시에 온 두 요청이 모두 교체에 성공할 수 있다.
// KEEPTTL은 값만 바꾸고 남은 만료를 그대로 둔다. 그래서 마감이 로그인한 날부터 센 그대로다.
// KEYS[1]=login:<sid>, KEYS[2]=rotated:<낸 번호>, ARGV=[낸 번호, 새 번호, 새 토큰(JSON), 유예 시간(초)]
const ROTATE_SCRIPT = `
local current = redis.call('GET', KEYS[1])
if not current then
	return 'missing'
end
if current == ARGV[1] then
	redis.call('SET', KEYS[1], ARGV[2], 'KEEPTTL')
	redis.call('SET', KEYS[2], ARGV[3], 'EX', ARGV[4])
	return ARGV[3]
end
local saved = redis.call('GET', KEYS[2])
if saved then
	return saved
end
redis.call('DEL', KEYS[1])
return 'reused'
`;

// 로그인 상태를 Redis에 적는 TokenStore 구현이다. 생성자에 `redis: Redis`라고 적으면 Nest가 RedisModule의 연결을 넣어 준다(주입).
// 실패(연결 끊김 등)는 잡지 않고 던진다. 전역 예외 필터가 500 C004로 바꾼다.
@Injectable()
export class RedisTokenStore extends TokenStore {
  constructor(private readonly redis: Redis) {
    super();
  }

  async startLogin(
    sid: string,
    refreshJti: string,
    ttlSeconds: number,
  ): Promise<void> {
    await this.redis.set(LOGIN_PREFIX + sid, refreshJti, 'EX', ttlSeconds);
  }

  async rotate(request: RotateRequest): Promise<RotateResult> {
    // 스크립트가 돌려주는 값은 우리가 위에서 정한 문자열뿐이다.
    const reply = (await this.redis.eval(
      ROTATE_SCRIPT,
      2, // KEYS의 개수. 이 뒤의 두 값이 KEYS, 나머지가 ARGV다.
      LOGIN_PREFIX + request.sid,
      ROTATED_PREFIX + request.usedJti,
      request.usedJti,
      request.nextJti,
      JSON.stringify(request.tokens),
      ROTATE_GRACE_SECONDS,
    )) as string;
    if (reply === 'missing' || reply === 'reused') return reply;
    return JSON.parse(reply) as IssuedTokens;
  }

  async endLogin(sid: string): Promise<void> {
    await this.redis.del(LOGIN_PREFIX + sid);
  }
}
