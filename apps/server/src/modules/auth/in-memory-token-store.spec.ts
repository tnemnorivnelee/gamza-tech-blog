import { InMemoryTokenStore } from './in-memory-token-store.js';
import type { IssuedTokens } from './token-store.js';

const pair = (name: string): IssuedTokens => ({
  accessToken: `a-${name}`,
  refreshToken: `r-${name}`,
});

describe('InMemoryTokenStore', () => {
  // 만료 시각을 비교하는 시험이라 Date만 가짜로 바꾼다.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
  });
  afterEach(() => vi.useRealTimers());
  const advance = (seconds: number) =>
    vi.setSystemTime(Date.now() + seconds * 1000);

  const rotate = (
    store: InMemoryTokenStore,
    usedJti: string,
    nextJti: string,
    sid = 's1',
    githubId = 'octo',
  ) => store.rotate({ githubId, sid, usedJti, nextJti, tokens: pair(nextJti) });

  it('지금 유효한 토큰이면 새 토큰을 주고, 그 다음에는 새 토큰만 유효하다', async () => {
    const store = new InMemoryTokenStore();
    await store.startLogin('octo', 's1', '1', 100);
    expect(await rotate(store, '1', '2')).toEqual(pair('2'));
    expect(await rotate(store, '2', '3')).toEqual(pair('3'));
  });

  it('10초 안에 같은 토큰이 또 오면 처음 결과를 그대로 주고 로그인은 유지된다', async () => {
    const store = new InMemoryTokenStore();
    await store.startLogin('octo', 's1', '1', 100);
    await rotate(store, '1', '2');
    advance(9);
    expect(await rotate(store, '1', 'late')).toEqual(pair('2'));
    expect(await rotate(store, '2', '3')).toEqual(pair('3'));
  });

  it('10초가 지난 옛 토큰이면 reused이고, 새 토큰까지 쓸 수 없게 된다', async () => {
    const store = new InMemoryTokenStore();
    await store.startLogin('octo', 's1', '1', 100);
    await rotate(store, '1', '2');
    advance(10);
    expect(await rotate(store, '1', 'x')).toBe('reused');
    expect(await rotate(store, '2', '3')).toBe('missing');
  });

  it('교체해도 마감은 늘어나지 않는다', async () => {
    const store = new InMemoryTokenStore();
    await store.startLogin('octo', 's1', '1', 100);
    advance(90);
    await rotate(store, '1', '2');
    advance(10);
    expect(await rotate(store, '2', '3')).toBe('missing');
  });

  it('로그인을 끝내면 유예 시간 안의 토큰도 missing이고, 다른 로그인은 그대로다', async () => {
    const store = new InMemoryTokenStore();
    await store.startLogin('octo', 's1', '1', 100);
    await store.startLogin('octo', 's2', '9', 100);
    await rotate(store, '1', '2');
    await store.endLogin('octo', 's1');
    expect(await rotate(store, '1', 'x')).toBe('missing');
    expect(await rotate(store, '2', 'x')).toBe('missing');
    expect(await rotate(store, '9', '10', 's2')).toEqual(pair('10'));
    await expect(store.endLogin('octo', 'nobody')).resolves.toBeUndefined();
  });

  it('모두 끝내면 그 사용자의 로그인만 모든 기기에서 끝난다', async () => {
    const store = new InMemoryTokenStore();
    await store.startLogin('octo', 's1', '1', 100);
    await store.startLogin('octo', 's2', '2', 100);
    await store.startLogin('octo2', 's3', '3', 100);
    await store.endAllLogins('octo');
    expect(await rotate(store, '1', 'x', 's1')).toBe('missing');
    expect(await rotate(store, '2', 'x', 's2')).toBe('missing');
    expect(await rotate(store, '3', '4', 's3', 'octo2')).toEqual(pair('4'));
  });
});
