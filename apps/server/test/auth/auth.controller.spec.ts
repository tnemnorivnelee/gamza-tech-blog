import { Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { CommonModule } from '../../src/common/common.module.js';
import { validateEnv } from '../../src/config/env.validation.js';
import { AuthModule } from '../../src/modules/auth/auth.module.js';
import { AuthService } from '../../src/modules/auth/auth.service.js';
import { InMemoryTokenStore } from '../../src/modules/auth/in-memory-token-store.js';
import { JwtTokenService } from '../../src/modules/auth/jwt-token.service.js';
import { TokenStore } from '../../src/modules/auth/token-store.js';
import {
  type User,
  UserRepository,
} from '../../src/modules/user/user.repository.js';

const USERS = new Map<string, User>([
  ['octo', { githubId: 'octo', role: 'USER', email: null }],
  ['boss', { githubId: 'boss', role: 'ADMIN', email: null }],
  ['newbie', { githubId: 'newbie', role: 'PRE_REGISTER', email: null }],
  ['waiting', { githubId: 'waiting', role: 'PENDING', email: null }],
]);

const REFRESH_TTL = 2592000; // 30일(초). env 기본값이다.
const DAY_MS = 24 * 3600 * 1000;
const REISSUE = '/api/auth/reissue';
const LOGOUT = '/api/auth/me/logout';
const T0 = new Date('2030-01-01T00:00:00.000Z').getTime();

// "name=value; Max-Age=3600; Secure"를 이름, 값, 속성(소문자 키)으로 나눈다.
function parseSetCookie(raw: string) {
  const [first, ...rest] = raw.split('; ');
  const eq = first.indexOf('=');
  const attrs = new Map<string, string>();
  for (const attr of rest) {
    const i = attr.indexOf('=');
    attrs.set(
      (i < 0 ? attr : attr.slice(0, i)).toLowerCase(),
      i < 0 ? '' : attr.slice(i + 1),
    );
  }
  return { name: first.slice(0, eq), value: first.slice(eq + 1), attrs };
}

async function createApp() {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        validate: validateEnv,
      }),
      CommonModule,
      AuthModule,
    ],
  })
    // 사용자 저장소와 토큰 저장소를 시험용으로 바꿔 끼운다(토큰 저장소는 가짜라서 Redis가 필요 없다).
    .overrideProvider(UserRepository)
    .useValue({
      findByGithubId: (githubId: string) =>
        Promise.resolve(USERS.get(githubId)),
    })
    .overrideProvider(TokenStore)
    .useClass(InMemoryTokenStore)
    .compile();
  const app = moduleRef.createNestApplication();
  await app.listen(0);
  const baseUrl = await app.getUrl();

  const request = async (
    method: 'GET' | 'POST',
    path: string,
    headers: Record<string, string> = {},
  ) => {
    const res = await fetch(`${baseUrl}${path}`, { method, headers });
    return {
      status: res.status,
      body: await res.json(),
      // getSetCookie는 Set-Cookie를 하나씩 배열로 준다. get('set-cookie')는 ", "로 이어 붙여서 Expires의 쉼표와 섞인다.
      setCookies: res.headers.getSetCookie().map(parseSetCookie),
    };
  };
  const auth = moduleRef.get(AuthService);
  // GitHub 로그인을 마친 상태를 만든다.
  const login = (githubId: string) =>
    auth.startLogin({ githubId, role: USERS.get(githubId)?.role ?? 'USER' });
  const reissue = (refreshToken: string) =>
    request('POST', REISSUE, { cookie: `refreshToken=${refreshToken}` });
  return {
    app,
    request,
    login,
    reissue,
    jwt: moduleRef.get(JwtTokenService),
    store: moduleRef.get(TokenStore),
  };
}

type TestApp = Awaited<ReturnType<typeof createApp>>;

// 인증 실패(가드)는 ResponseDto 모양이고 data에 코드가 들어간다. 일반 에러(ErrorResponse)와 모양이 다르다.
const expectGuardFailure = (
  res: { status: number; body: unknown },
  status: number,
  code: string,
) => {
  expect(res.status).toBe(status);
  expect(res.body).toEqual({
    status,
    message: expect.any(String),
    data: code,
    timestamp: expect.any(Number),
  });
};

const expectErrorResponse = (
  res: { status: number; body: unknown },
  status: number,
  code: string,
) => {
  expect(res.status).toBe(status);
  expect(res.body).toEqual({
    message: expect.any(String),
    status,
    errors: [],
    code,
  });
};

type Reply = Awaited<ReturnType<TestApp['request']>>;
const cookieOf = (res: Reply, name: string) => {
  const cookie = res.setCookies.find((c) => c.name === name);
  if (cookie === undefined) throw new Error(`${name} 쿠키가 없다`);
  return cookie;
};
// 로그인이 끝났을 때: 두 쿠키가 Max-Age=0으로 만료된다. 속성은 만들 때와 같아야 브라우저가 지운다.
const expectCookiesExpired = (res: Reply) => {
  expect(res.setCookies.map((c) => c.name)).toEqual([
    'authorization',
    'refreshToken',
  ]);
  for (const cookie of res.setCookies) {
    expect(cookie.value).toBe('');
    expect(cookie.attrs.get('max-age')).toBe('0');
    expectAuthCookieAttributes(cookie);
  }
};
const expectAuthCookieAttributes = (cookie: Reply['setCookies'][number]) => {
  expect(cookie.attrs.get('path')).toBe('/');
  expect(cookie.attrs.get('samesite')).toBe(
    cookie.name === 'authorization' ? 'Lax' : 'None',
  );
  expect(cookie.attrs.has('secure')).toBe(true);
  expect(cookie.attrs.has('httponly')).toBe(true);
};

describe('POST /api/auth/reissue, /api/auth/me/logout', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createApp();
  });

  afterAll(() => t.app.close());

  // 만료와 유예 시간을 초 단위로 비교하려고 Date만 멈춰 둔다.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const at = (ms: number) => vi.setSystemTime(T0 + ms);

  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

  describe('reissue', () => {
    it.each([
      ['쿠키 헤더가 없음', {}],
      ['다른 이름의 쿠키만 있음', { cookie: 'theme=dark; authorization=x' }],
      ['이름 대소문자가 다름', { cookie: 'refreshtoken=x' }],
    ])(
      '리프레시 쿠키가 없으면(%s) HTTP 200이지만 본문 status는 401이고 쿠키는 내려가지 않는다',
      async (_name, headers) => {
        const res = await t.request('POST', REISSUE, headers);
        expect(res.status).toBe(200);
        // data 키가 없다.
        expect(res.body).toEqual({
          status: 401,
          message: '리프레시 토큰이 없습니다.',
          timestamp: expect.any(Number),
        });
        expect(res.setCookies).toEqual([]);
      },
    );

    it('두 토큰을 모두 새 값으로 주고, 본문에는 액세스 토큰만 담는다', async () => {
      const first = await t.login('octo');
      at(3600_000);
      const res = await t.request('POST', REISSUE, {
        cookie: `theme=dark; refreshToken=${first.refreshToken}`,
      });

      expect(res.status).toBe(200);
      const access = cookieOf(res, 'authorization');
      const refresh = cookieOf(res, 'refreshToken');
      expect(res.body).toEqual({
        status: 200,
        message: '토큰 재발급 성공',
        data: { authorization: access.value },
        timestamp: expect.any(Number),
      });
      expect(res.setCookies).toHaveLength(2);
      expect(access.value).not.toBe(first.accessToken);
      expect(refresh.value).not.toBe(first.refreshToken);
      expect(t.jwt.verifyAccess(access.value)).toMatchObject({
        githubId: 'octo',
        role: 'USER',
      });
      for (const cookie of res.setCookies) {
        expectAuthCookieAttributes(cookie);
        expect(cookie.attrs.has('domain')).toBe(false);
      }
      // 액세스는 새 1시간에서 여유 10초를 뺀 값, 리프레시는 처음 마감까지 남은 시간(30일 - 1시간)이다.
      expect(access.attrs.get('max-age')).toBe('3590');
      expect(refresh.attrs.get('max-age')).toBe(String(REFRESH_TTL - 3600));
    });

    it('갱신을 거듭해도 로그인한 날부터 30일이면 끝난다', async () => {
      let { refreshToken } = await t.login('octo');
      for (const day of [10, 20, 29]) {
        at(day * DAY_MS);
        const res = await t.reissue(refreshToken);
        expect(res.status).toBe(200);
        refreshToken = cookieOf(res, 'refreshToken').value;
      }
      at(30 * DAY_MS);
      expectErrorResponse(await t.reissue(refreshToken), 403, 'J004');
    });

    it('role은 재발급할 때 DB에서 다시 읽는다. 승인 대기 토큰은 1분이라 승인이 곧 반영된다', async () => {
      const { refreshToken } = await t.login('waiting');
      const pending = await t.reissue(refreshToken);
      expect(cookieOf(pending, 'authorization').attrs.get('max-age')).toBe(
        '50',
      );

      const waiting = USERS.get('waiting') as User;
      USERS.set('waiting', { ...waiting, role: 'USER' });
      try {
        at(60_000);
        const approved = await t.reissue(
          cookieOf(pending, 'refreshToken').value,
        );
        const access = cookieOf(approved, 'authorization');
        expect(t.jwt.verifyAccess(access.value)?.role).toBe('USER');
        expect(access.attrs.get('max-age')).toBe('3590');
      } finally {
        USERS.set('waiting', waiting);
      }
    });

    it('같은 토큰으로 동시에, 또는 10초 안에 다시 요청하면 모두 같은 토큰을 받는다', async () => {
      const { refreshToken } = await t.login('octo');
      const replies = await Promise.all(
        Array.from({ length: 5 }, () => t.reissue(refreshToken)),
      );
      at(9_000);
      replies.push(await t.reissue(refreshToken));

      const pairs = replies.map((res) => res.setCookies.map((c) => c.value));
      for (const values of pairs) expect(values).toEqual(pairs[0]);
      expect(pairs[0]).toHaveLength(2);
    });

    it('이미 쓴 토큰이 10초 뒤에 다시 오면 그 로그인을 끝낸다. 다른 기기의 로그인은 그대로다', async () => {
      const warn = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});
      const stolen = await t.login('octo');
      const otherDevice = await t.login('octo');
      const owner = await t.reissue(stolen.refreshToken);

      at(10_000);
      const thief = await t.reissue(stolen.refreshToken);

      expectErrorResponse(thief, 403, 'J004');
      expectCookiesExpired(thief);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).not.toContain(
        stolen.refreshToken,
      );
      const after = await t.reissue(cookieOf(owner, 'refreshToken').value);
      expectErrorResponse(after, 403, 'J004');
      expect((await t.reissue(otherDevice.refreshToken)).status).toBe(200);
    });

    it('탈퇴해서 DB에 없는 사용자는 다시 받을 수 없다', async () => {
      const { refreshToken } = await t.login('ghost');
      const res = await t.reissue(refreshToken);
      expectErrorResponse(res, 403, 'J004');
      expectCookiesExpired(res);
    });

    it.each([
      ['토큰 모양이 아님(배포 전 형식 포함)', () => 'not-a-jwt'],
      ['값이 비어 있음', () => ''],
      [
        'Bearer가 붙음',
        async () => `Bearer ${(await t.login('octo')).refreshToken}`,
      ],
      ['액세스 토큰을 넣음', async () => (await t.login('octo')).accessToken],
    ])(
      '쓸 수 없는 값이면(%s) 403 J004이고 두 쿠키를 지운다',
      async (_name, make) => {
        const res = await t.reissue(await make());
        expectErrorResponse(res, 403, 'J004');
        expectCookiesExpired(res);
      },
    );

    // 장애는 로그인이 끝난 것이 아니다. 쿠키를 지우면 잠깐의 장애로 접속 중인 사용자가 모두 로그아웃된다.
    it('저장소 장애면 500 C004이고 쿠키를 건드리지 않아, 복구 뒤 같은 토큰으로 갱신된다', async () => {
      const { refreshToken } = await t.login('octo');
      vi.spyOn(t.store, 'rotate').mockRejectedValueOnce(
        new Error('Command timed out'),
      );
      const res = await t.reissue(refreshToken);
      expectErrorResponse(res, 500, 'C004');
      expect(res.setCookies).toEqual([]);
      expect((await t.reissue(refreshToken)).status).toBe(200);
    });

    it('공개 경로다. 깨진 액세스 토큰을 같이 보내도 가드가 막지 않는다', async () => {
      const { refreshToken } = await t.login('octo');
      const res = await t.request('POST', REISSUE, {
        cookie: `refreshToken=${refreshToken}`,
        ...bearer('garbage'),
      });
      expect(res.status).toBe(200);
    });
  });

  describe('logout', () => {
    // 가입 중이거나 승인을 기다리는 사용자도 로그아웃할 수 있다.
    it.each(['octo', 'boss', 'newbie', 'waiting'])(
      '%s: 이 로그인을 끝내고 두 쿠키를 만료시킨다',
      async (githubId) => {
        const { accessToken, refreshToken } = await t.login(githubId);
        const res = await t.request('POST', LOGOUT, bearer(accessToken));

        expect(res.status).toBe(200);
        // data 키가 없다.
        expect(res.body).toEqual({
          status: 200,
          message: '로그아웃되었습니다.',
          timestamp: expect.any(Number),
        });
        expectCookiesExpired(res);
        expectErrorResponse(await t.reissue(refreshToken), 403, 'J004');
      },
    );

    it('쿠키로만 인증해도 로그인이 끝난다', async () => {
      const { accessToken, refreshToken } = await t.login('octo');
      const res = await t.request('POST', LOGOUT, {
        cookie: `authorization=${accessToken}`,
      });
      expect(res.status).toBe(200);
      expect((await t.reissue(refreshToken)).status).toBe(403);
    });

    it('같은 사용자의 다른 기기 로그인은 그대로다', async () => {
      const phone = await t.login('octo');
      const laptop = await t.login('octo');
      await t.request('POST', LOGOUT, bearer(phone.accessToken));
      expect((await t.reissue(laptop.refreshToken)).status).toBe(200);
    });

    it('로그인이 필요하다. 토큰이 없으면 403 J004다', async () => {
      expectGuardFailure(await t.request('POST', LOGOUT), 403, 'J004');
    });
  });
});

// ConfigModule은 검증한 값을 process.env에도 써 넣는다. 앱 둘을 한꺼번에 띄우면 값이 서로 새므로,
// 환경변수를 stub한 앱을 이 describe 안에서만 띄우고 끝나면 되돌린다.
// 빈 문자열: `cp .env.example .env`로 만든 .env는 COOKIE_DOMAIN=이 비어 있다. 검증을 거친 값은 undefined지만
// ConfigService는 그 값이 없으면 process.env를 읽어서 컨트롤러에는 ''가 들어올 수 있다. 그래도 Domain 속성은 빠져야 한다.
describe.each([
  ['.gamza.xyz', '.gamza.xyz'],
  ['', undefined],
])('COOKIE_DOMAIN이 "%s"이면', (value, expected) => {
  let t: TestApp;

  beforeAll(async () => {
    vi.stubEnv('COOKIE_DOMAIN', value);
    t = await createApp();
  });

  afterAll(async () => {
    await t.app.close();
    vi.unstubAllEnvs();
  });

  it(`reissue와 logout의 쿠키 Domain은 ${expected ?? '없음'}이다`, async () => {
    const { accessToken, refreshToken } = await t.login('octo');
    const reissued = await t.reissue(refreshToken);
    const loggedOut = await t.request('POST', LOGOUT, {
      authorization: `Bearer ${accessToken}`,
    });
    const cookies = [...reissued.setCookies, ...loggedOut.setCookies];
    expect(cookies).toHaveLength(4);
    for (const cookie of cookies)
      expect(cookie.attrs.get('domain')).toBe(expected);
  });
});
