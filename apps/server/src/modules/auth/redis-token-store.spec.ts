import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { RedisTokenStore } from './redis-token-store.js';
import type { IssuedTokens } from './token-store.js';

// 진짜 Redis로 하는 시험이다(m2-auth-plan.md D4). Lua와 만료(TTL)는 가짜로는 증명할 수 없다.
// 접속 정보는 앱과 같은 환경변수를 읽고, 없으면 로컬 Compose 주소(127.0.0.1:6379)를 쓴다.
const options = {
  host: process.env.REDIS_HOST || '127.0.0.1',
  port: Number(process.env.REDIS_PORT) || 6379,
  password: process.env.REDIS_PASSWORD || undefined,
};

// 연결되는지 먼저 본다. 안 되면 다시 시도하지 않고 바로 false다.
async function canConnect(): Promise<boolean> {
  const probe = new Redis({
    ...options,
    lazyConnect: true,
    retryStrategy: () => null,
    maxRetriesPerRequest: 0,
  });
  probe.on('error', () => {}); // 연결 실패는 결과(false)로만 쓴다. 이벤트를 받아 두지 않으면 콘솔에 찍힌다.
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
// 로컬에는 Redis가 없을 수 있어 건너뛴다. 하지만 CI에는 서비스 컨테이너가 항상 있어야 하므로, 건너뛰지 않고 실패시킨다.
// 조용히 건너뛰면 CI가 통과해도 Redis는 한 번도 시험되지 않는다.
if (!reachable && process.env.CI) {
  throw new Error(
    'CI인데 Redis에 연결할 수 없습니다. .github/workflows/ci.yml의 services.redis를 확인하세요.',
  );
}

// 개발용 Redis의 실제 로그인과 겹치지 않는 시험용 사용자다.
const USER = `test_${randomUUID()}`;
const loginKey = (sid: string) => `login:${USER}:${sid}`;

describe.skipIf(!reachable)('RedisTokenStore (진짜 Redis)', () => {
  let redis: Redis;
  let store: RedisTokenStore;
  // 시험이 만든 키. 시험마다 끝나면 지운다.
  const created: string[] = [];

  // 시험마다 새 이름을 쓴다. 서로 겹치지 않고, 개발용 Redis에 이미 있는 데이터와도 겹치지 않는다.
  // 같은 이름으로 두 종류 키를 모두 청소 대상에 올려 두어서, 어떤 키를 만들었는지 일일이 적지 않아도 된다.
  const newId = () => {
    const id = randomUUID();
    created.push(loginKey(id), `rotated:${id}`);
    return id;
  };
  // 남은 수명이 기대한 값 근처인지 본다(시험이 도는 사이 몇 초는 흐를 수 있다).
  const expectTtlAbout = async (key: string, seconds: number) => {
    const ttl = await redis.ttl(key);
    expect(ttl).toBeGreaterThan(seconds - 5);
    expect(ttl).toBeLessThanOrEqual(seconds);
  };

  beforeAll(() => {
    redis = new Redis(options);
    store = new RedisTokenStore(redis);
  });
  afterEach(async () => {
    vi.restoreAllMocks(); // 시험에서 바꾼 eval을 되돌린 뒤에 청소한다.
    if (created.length > 0) await redis.del(...created);
    created.length = 0;
  });
  afterAll(async () => {
    await redis.quit();
  });

  const pair = (name: string): IssuedTokens => ({
    accessToken: `a-${name}`,
    refreshToken: `r-${name}`,
  });
  const rotate = (sid: string, usedJti: string, nextJti: string) =>
    store.rotate({
      githubId: USER,
      sid,
      usedJti,
      nextJti,
      tokens: pair(nextJti),
    });

  it('로그인을 시작하면 지금 유효한 토큰 번호를 수명과 함께 적는다', async () => {
    const [sid, first] = [newId(), newId()];
    await store.startLogin(USER, sid, first, 100);
    expect(await redis.get(loginKey(sid))).toBe(first);
    await expectTtlAbout(loginKey(sid), 100);
  });

  it('지금 유효한 토큰이면 새 토큰을 주고 번호를 바꾼다. 마감은 늘어나지 않는다', async () => {
    const [sid, first, second] = [newId(), newId(), newId()];
    await store.startLogin(USER, sid, first, 100);
    await redis.expire(loginKey(sid), 50); // 50초가 지난 셈이다.

    expect(await rotate(sid, first, second)).toEqual(pair(second));

    expect(await redis.get(loginKey(sid))).toBe(second);
    await expectTtlAbout(loginKey(sid), 50);
    await expectTtlAbout(`rotated:${first}`, 10);
  });

  // Lua가 한 덩어리로 도는지 보는 시험이다. 확인과 교체를 따로 보내면 여러 요청이 저마다 다른 토큰을 받는다.
  it('같은 토큰으로 동시에 와도 모두 같은 결과를 받고 로그인은 유지된다', async () => {
    const [sid, first] = [newId(), newId()];
    await store.startLogin(USER, sid, first, 100);
    const candidates = Array.from({ length: 8 }, newId);

    const results = await Promise.all(
      candidates.map((next) => rotate(sid, first, next)),
    );

    const current = (await redis.get(loginKey(sid))) ?? '';
    expect(candidates).toContain(current);
    for (const result of results) expect(result).toEqual(pair(current));
  });

  it('유예 시간이 지난 옛 토큰이면 reused이고 로그인이 끝난다', async () => {
    const [sid, first, second] = [newId(), newId(), newId()];
    await store.startLogin(USER, sid, first, 100);
    await rotate(sid, first, second);
    await redis.del(`rotated:${first}`); // 10초가 지난 셈이다.

    expect(await rotate(sid, first, newId())).toBe('reused');

    expect(await redis.exists(loginKey(sid))).toBe(0);
    expect(await rotate(sid, second, newId())).toBe('missing');
  });

  it('로그인을 끝내면 유예 시간 안의 토큰도 missing이고, 다른 로그인은 그대로다', async () => {
    const [sid, first, second] = [newId(), newId(), newId()];
    const [otherSid, otherFirst, otherSecond] = [newId(), newId(), newId()];
    await store.startLogin(USER, sid, first, 100);
    await store.startLogin(USER, otherSid, otherFirst, 100);
    await rotate(sid, first, second);

    await store.endLogin(USER, sid);

    expect(await rotate(sid, first, newId())).toBe('missing');
    expect(await rotate(otherSid, otherFirst, otherSecond)).toEqual(
      pair(otherSecond),
    );
    await expect(store.endLogin(USER, newId())).resolves.toBeUndefined();
  });

  it('모두 끝내면 그 사용자의 로그인만 모든 기기에서 끝난다', async () => {
    const [laptop, phone, jti] = [newId(), newId(), newId()];
    // 이름이 이 사용자의 이름으로 시작하는 다른 사용자다. ':'까지 맞추지 않으면 같이 지워진다.
    const other = `login:${USER}2:${laptop}`;
    created.push(other);
    await store.startLogin(USER, laptop, jti, 100);
    await store.startLogin(USER, phone, jti, 100);
    await store.startLogin(`${USER}2`, laptop, jti, 100);

    await store.endAllLogins(USER);

    expect(await redis.exists(loginKey(laptop), loginKey(phone))).toBe(0);
    expect(await redis.exists(other)).toBe(1);
  });

  it('Redis가 실패하면 삼키지 않고 던진다', async () => {
    vi.spyOn(redis, 'eval').mockRejectedValueOnce(new Error('redis down'));
    await expect(rotate(newId(), newId(), newId())).rejects.toThrow(
      'redis down',
    );
  });
});
