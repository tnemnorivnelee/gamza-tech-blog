import { Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { CommonModule } from '../../src/common/common.module.js';
import { validateEnv } from '../../src/config/env.validation.js';
import { AuthModule } from '../../src/modules/auth/auth.module.js';
import {
  GithubClient,
  type GithubProfile,
} from '../../src/infra/github/github-client.js';
import { AuthService } from '../../src/modules/auth/auth.service.js';
import { InMemoryTokenStore } from '../../src/modules/auth/in-memory-token-store.js';
import { JwtTokenService } from '../../src/modules/auth/jwt-token.service.js';
import { TokenStore } from '../../src/modules/auth/token-store.js';
import { GithubTokenStore } from '../../src/modules/github-token/github-token-store.js';
import { InMemoryGithubTokenStore } from '../../src/modules/github-token/in-memory-github-token-store.js';
import { ProfileImageService } from '../../src/modules/profile-image/profile-image.service.js';
import { InMemoryUserRepository } from '../../src/modules/user/in-memory-user.repository.js';
import { UserRepository } from '../../src/modules/user/user.repository.js';

// 시험용 가짜 값. 비밀값은 파일에 적지 않고 계산한다.
const GITHUB_TOKEN = Buffer.alloc(8, 'g').toString('hex');
const CLIENT_SECRET = Buffer.alloc(8, 's').toString('hex');
const CODE = 'test-code';
const CALLBACK = '/login/oauth2/code/github';
const FAILURE = '/oauth2/authorization/github?error';
const REFRESH_TTL = 2592000; // 30일(초). env 기본값이다.

// GitHub에 실제로 요청하지 않는 가짜. 부른 순서를 calls에 적고, fail로 실패시킬 단계를 고른다.
class FakeGithubClient extends GithubClient {
  calls: string[] = [];
  fail: 'exchange' | 'profile' | undefined;
  // 코드를 바꿔 주는 GitHub 액세스 토큰. 로그인을 두 번 하며 다른 값을 줄 때 바꾼다.
  accessToken = GITHUB_TOKEN;
  profile: GithubProfile = {
    id: 1001,
    login: 'octocat',
    name: 'The Octocat',
    email: 'octo@example.com',
    avatarUrl: 'https://avatars.githubusercontent.com/u/1001',
  };

  exchangeCode(code: string): Promise<string> {
    this.calls.push(`exchange:${code}`);
    if (this.fail === 'exchange') {
      return Promise.reject(
        new Error('GitHub 액세스 토큰 요청 실패: HTTP 401'),
      );
    }
    return Promise.resolve(this.accessToken);
  }

  fetchProfile(accessToken: string): Promise<GithubProfile> {
    this.calls.push(`profile:${accessToken}`);
    if (this.fail === 'profile') {
      return Promise.reject(new Error('GitHub 프로필 조회 실패: HTTP 500'));
    }
    return Promise.resolve(this.profile);
  }

  // 로그인 뒤 이메일 보강용. primaryEmail이 null이면 "인증된 주 이메일이 없다"며 던지고,
  // emailLookup이 'pending'이면 끝나지 않는다(응답이 보강을 기다리지 않는지 보려는 것이다).
  primaryEmail: string | null = 'primary@example.com';
  emailLookup: 'normal' | 'pending' = 'normal';

  fetchPrimaryEmail(accessToken: string): Promise<string> {
    this.calls.push(`email:${accessToken}`);
    if (this.emailLookup === 'pending') return new Promise(() => {});
    if (this.primaryEmail === null) {
      return Promise.reject(
        new Error('GitHub 주 이메일(인증됨)을 찾을 수 없습니다'),
      );
    }
    return Promise.resolve(this.primaryEmail);
  }

  // 아래 넷은 글 쓰기(M6-5c)가 쓰는 요청이다. 로그인은 부르지 않는다. 부르면 시험이 알아채게 던진다.
  isTokenValid(): Promise<boolean> {
    return this.unused('isTokenValid');
  }

  createRepositoryIfNotExists(): Promise<void> {
    return this.unused('createRepositoryIfNotExists');
  }

  createOrUpdateFile(): Promise<string> {
    return this.unused('createOrUpdateFile');
  }

  deleteFile(): Promise<string> {
    return this.unused('deleteFile');
  }

  private unused(name: string): Promise<never> {
    this.calls.push(`unexpected:${name}`);
    return Promise.reject(new Error(`로그인에서 ${name}를 부르면 안 된다`));
  }
}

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

// 환경변수 기본값에 이 값들을 얹어 앱을 만든다. ConfigModule.forRoot가 불리는 순간 검증하므로 그 전에 넣어야 한다.
const defaultEnv: Record<string, string> = {
  GITHUB_CLIENT_ID: 'test-client-id',
  GITHUB_CLIENT_SECRET: CLIENT_SECRET,
  GITHUB_REDIRECT_URI: 'http://localhost:3000/login/oauth2/code/github',
  COOKIE_DOMAIN: '.gamza.xyz',
};

async function createApp(env: Record<string, string> = {}) {
  for (const [name, value] of Object.entries({ ...defaultEnv, ...env })) {
    vi.stubEnv(name, value);
  }
  const github = new FakeGithubClient();
  // 프로필 이미지 보강은 가짜다. 진짜는 GitHub 아바타를 내려받아 저장소에 올리고 DB에 쓴다(profile-image.service.spec.ts가 본다).
  const profileImages = {
    attachGithubAvatarIfAbsent: vi.fn().mockResolvedValue(undefined),
  };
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
    // 사용자 저장소와 토큰 저장소는 메모리 구현으로 바꾼다. 기본 사용자 저장소는 Prisma라서, 그대로 두면 이 시험이 개발용 DB에 사용자를 만든다.
    // 토큰 저장소도 가짜라서 Redis가 필요 없다.
    .overrideProvider(GithubClient)
    .useValue(github)
    .overrideProvider(TokenStore)
    .useClass(InMemoryTokenStore)
    .overrideProvider(UserRepository)
    .useClass(InMemoryUserRepository)
    // GitHub 토큰 보관소도 메모리 가짜다. 기본(암호화해서 DB에)을 그대로 두면 이 시험이 개발용 DB를 건드린다.
    .overrideProvider(GithubTokenStore)
    .useClass(InMemoryGithubTokenStore)
    .overrideProvider(ProfileImageService)
    .useValue(profileImages)
    .compile();
  const app = moduleRef.createNestApplication();
  await app.listen(0);
  const baseUrl = await app.getUrl();

  // redirect: 'manual'이어야 302를 따라가지 않고 그대로 볼 수 있다.
  const get = async (path: string, headers: Record<string, string> = {}) => {
    const res = await fetch(`${baseUrl}${path}`, {
      redirect: 'manual',
      headers,
    });
    return {
      status: res.status,
      location: res.headers.get('location'),
      setCookies: res.headers.getSetCookie().map(parseSetCookie),
      text: await res.text(),
    };
  };

  // 1단계를 부르고 state와 세션 쿠키를 꺼낸다. 브라우저가 쿠키를 들고 있다가 콜백에 보내는 것을 흉내 낸다.
  const start = async () => {
    const res = await get('/oauth2/authorization/github');
    const session = res.setCookies.find((c) => c.name === 'connect.sid');
    return {
      res,
      state:
        new URL(res.location ?? 'http://none').searchParams.get('state') ?? '',
      cookie: session ? `${session.name}=${session.value}` : undefined,
    };
  };
  const callback = (query: string, cookie?: string) =>
    get(`${CALLBACK}?${query}`, cookie ? { cookie } : {});
  // 시작부터 콜백까지 정상으로 한 번 로그인한다.
  const login = async (extraQuery = '') => {
    const { state, cookie } = await start();
    return callback(`code=${CODE}&state=${state}${extraQuery}`, cookie);
  };

  return {
    app,
    github,
    profileImages,
    get,
    start,
    callback,
    login,
    users: moduleRef.get(UserRepository),
    jwt: moduleRef.get(JwtTokenService),
    auth: moduleRef.get(AuthService),
    githubTokens: moduleRef.get<GithubTokenStore, InMemoryGithubTokenStore>(
      GithubTokenStore,
    ),
  };
}

type TestApp = Awaited<ReturnType<typeof createApp>>;

const authCookies = (res: { setCookies: { name: string }[] }) =>
  res.setCookies.filter(
    (c) => c.name === 'authorization' || c.name === 'refreshToken',
  );

const cookieValue = (
  res: { setCookies: { name: string; value: string }[] },
  name: string,
) => res.setCookies.find((c) => c.name === name)?.value ?? '';
// 쿠키 수명은 토큰의 남은 초(버림)라서, 토큰을 만든 뒤 흐른 시간만큼 조금 작을 수 있다.
const expectMaxAge = (
  cookie: { attrs: Map<string, string> } | undefined,
  seconds: number,
) => {
  const maxAge = Number(cookie?.attrs.get('max-age'));
  expect(maxAge).toBeGreaterThan(seconds - 5);
  expect(maxAge).toBeLessThanOrEqual(seconds);
};

describe('GitHub 로그인', () => {
  let t: TestApp;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    t = await createApp();
  });

  afterEach(async () => {
    await t.app.close();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe('GET /oauth2/authorization/github (시작)', () => {
    it('토큰 없이 부를 수 있고 GitHub 승인 화면으로 302를 보낸다', async () => {
      const { res } = await t.start();

      expect(res.status).toBe(302);
      const url = new URL(res.location ?? '');
      expect(`${url.origin}${url.pathname}`).toBe(
        'https://github.com/login/oauth/authorize',
      );
      // 옛 Spring이 만들던 주소와 같은 매개변수다(순서까지).
      expect([...url.searchParams.keys()]).toEqual([
        'response_type',
        'client_id',
        'scope',
        'state',
        'redirect_uri',
      ]);
      expect(url.searchParams.get('response_type')).toBe('code');
      expect(url.searchParams.get('client_id')).toBe('test-client-id');
      expect(url.searchParams.get('scope')).toBe('read:user user:email repo');
      expect(url.searchParams.get('redirect_uri')).toBe(
        defaultEnv.GITHUB_REDIRECT_URI,
      );
      // 임의의 32바이트를 base64url로 쓴 43자다(옛 Spring도 같다).
      expect(url.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it('state를 서버 세션에 넣고 브라우저에는 세션 쿠키만 준다(HttpOnly, Lax, Secure 없음)', async () => {
      const { res } = await t.start();

      const session = res.setCookies.find((c) => c.name === 'connect.sid');
      expect(session).toBeDefined();
      expect(session?.attrs.has('httponly')).toBe(true);
      expect(session?.attrs.get('samesite')).toBe('Lax');
      expect(session?.attrs.has('secure')).toBe(false);
      // state 값이 쿠키에 그대로 들어 있지 않다(서버 메모리에만 있다).
      const { state } = await t.start();
      expect(decodeURIComponent(session?.value ?? '')).not.toContain(state);
    });

    it('부를 때마다 다른 state를 만든다', async () => {
      const first = await t.start();
      const second = await t.start();

      expect(first.state).not.toBe(second.state);
    });
  });

  describe('GET /login/oauth2/code/github (콜백) 성공', () => {
    it('처음 온 사용자는 PRE_REGISTER로 만들고, 쿠키 두 개를 심어 프론트로 302를 보낸다', async () => {
      const res = await t.login();

      expect(res.status).toBe(302);
      expect(res.location).toBe('https://blog.gamza.xyz');
      expect(await t.users.findByGithubId('g_1001')).toEqual({
        githubId: 'g_1001',
        role: 'PRE_REGISTER',
        name: 'The Octocat',
        nickname: 'octocat',
        email: 'octo@example.com',
      });
      // 코드를 토큰으로 바꾼 뒤 그 토큰으로 프로필을 조회한다.
      expect(t.github.calls).toEqual([
        `exchange:${CODE}`,
        `profile:${GITHUB_TOKEN}`,
      ]);
    });

    it('이름과 이메일을 비공개로 둔 사용자는 이름에 login을 쓰고 이메일은 null로 만든다', async () => {
      t.github.profile = { ...t.github.profile, name: null, email: null };
      // 로그인 뒤 이메일 보강이 끝나기 전의 상태를 보려고 보강을 멈춰 둔다(보강은 아래 '로그인 뒤 이메일 보강'에서 시험한다).
      t.github.emailLookup = 'pending';

      await t.login();

      expect(await t.users.findByGithubId('g_1001')).toMatchObject({
        name: 'octocat',
        nickname: 'octocat',
        email: null,
      });
    });

    it('이미 있는 사용자는 아무것도 바꾸지 않는다', async () => {
      const existing = {
        githubId: 'g_1001',
        role: 'USER' as const,
        name: '기존 이름',
        nickname: 'old-nick',
        email: 'old@example.com',
      };
      await t.users.create(existing);

      const res = await t.login();

      expect(res.location).toBe('https://blog.gamza.xyz');
      expect(await t.users.findByGithubId('g_1001')).toEqual(existing);
      expect(authCookies(res)).toHaveLength(2);
    });

    it('액세스 쿠키(authorization)와 리프레시 쿠키(refreshToken)는 둘 다 HttpOnly이고 수명은 토큰과 같다', async () => {
      const res = await t.login();

      const access = res.setCookies.find((c) => c.name === 'authorization');
      const refresh = res.setCookies.find((c) => c.name === 'refreshToken');
      expectMaxAge(access, 3590);
      expect(access?.attrs.get('domain')).toBe('.gamza.xyz');
      expect(access?.attrs.get('path')).toBe('/');
      expect(access?.attrs.get('samesite')).toBe('Lax');
      expect(access?.attrs.has('secure')).toBe(true);
      expect(access?.attrs.has('httponly')).toBe(true);
      // 리프레시 쿠키도 Lax다. None이면 다른 사이트가 보낸 POST에 실려 프론트가 갱신해 버린다.
      expectMaxAge(refresh, REFRESH_TTL);
      expect(refresh?.attrs.get('domain')).toBe('.gamza.xyz');
      expect(refresh?.attrs.get('path')).toBe('/');
      expect(refresh?.attrs.get('samesite')).toBe('Lax');
      expect(refresh?.attrs.has('secure')).toBe(true);
      expect(refresh?.attrs.has('httponly')).toBe(true);
    });

    it('액세스 토큰에는 DB의 role이 담기고, 두 토큰은 같은 로그인 번호를 가진다', async () => {
      const res = await t.login();

      const access = t.jwt.verifyAccess(cookieValue(res, 'authorization'));
      const refresh = t.jwt.verifyRefresh(cookieValue(res, 'refreshToken'));
      const user = await t.users.findByGithubId('g_1001');
      expect(access).toMatchObject({ githubId: 'g_1001', role: user?.role });
      expect(refresh).toMatchObject({ githubId: 'g_1001', sid: access?.sid });
    });

    it('다시 로그인해도 다른 기기의 로그인은 그대로다(로그인마다 따로 센다)', async () => {
      const first = await t.login();
      const second = await t.login();

      for (const res of [first, second]) {
        const refreshToken = cookieValue(res, 'refreshToken');
        await expect(t.auth.reissue(refreshToken)).resolves.toMatchObject({
          accessToken: expect.any(String),
        });
      }
    });

    // location은 콜백 요청에서 읽는다. 허용 목록(기본은 blog 하나)에 없거나 값이 없으면 기본값이다.
    it.each([
      ['값이 없다', '', 'https://blog.gamza.xyz'],
      ['목록에 있다', '&location=blog', 'https://blog.gamza.xyz'],
      [
        '대소문자와 앞뒤 공백을 정리한다',
        '&location=%20BLOG%20',
        'https://blog.gamza.xyz',
      ],
      ['목록에 없다', '&location=dev', 'https://blog.gamza.xyz'],
      ['다른 도메인을 넣는다', '&location=evil.com', 'https://blog.gamza.xyz'],
      ['빈 값이다', '&location=', 'https://blog.gamza.xyz'],
      [
        '여러 번 오면 첫 값만 본다(첫 값이 목록 밖)',
        '&location=dev&location=blog',
        'https://blog.gamza.xyz',
      ],
      [
        '여러 번 오면 첫 값만 본다(첫 값이 목록 안)',
        '&location=blog&location=dev',
        'https://blog.gamza.xyz',
      ],
    ])('location %s → 이동 주소', async (_name, extraQuery, expected) => {
      const res = await t.login(extraQuery);

      expect(res.status).toBe(302);
      expect(res.location).toBe(expected);
    });
  });

  // 이메일을 비공개로 둔 사용자는 프로필의 email이 비어 있다. 로그인 응답을 보낸 뒤 따로 GitHub 주 이메일로 채운다(옛 GithubPostLoginHandler).
  describe('로그인 뒤 이메일 보강', () => {
    const emailOf = async () => (await t.users.findByGithubId('g_1001'))?.email;
    const existingUser = (email: string | null) =>
      t.users.create({
        githubId: 'g_1001',
        role: 'USER',
        name: '기존 이름',
        nickname: 'old-nick',
        email,
      });

    it('프로필에 이메일이 없으면 로그인 뒤 GitHub 주 이메일로 채운다', async () => {
      t.github.profile = { ...t.github.profile, email: null };

      const res = await t.login();

      expect(res.location).toBe('https://blog.gamza.xyz');
      // 코드 교환 때 받은 GitHub 토큰으로 조회한다.
      expect(t.github.calls).toContain(`email:${GITHUB_TOKEN}`);
      await vi.waitFor(async () =>
        expect(await emailOf()).toBe('primary@example.com'),
      );
    });

    it('이미 이메일이 있으면 GitHub 주 이메일을 부르지 않는다', async () => {
      await t.login(); // 프로필에 공개 이메일이 있는 새 사용자

      expect(t.github.calls.some((c) => c.startsWith('email:'))).toBe(false);
      expect(await emailOf()).toBe('octo@example.com');
    });

    // 로그인마다 비었는지 다시 본다(첫 로그인만이 아니다). 공백뿐인 이메일도 비어 있는 것이다.
    it.each([null, '', '   '])(
      '기존 사용자의 이메일이 비어 있으면(%j) 다음 로그인에서 채운다',
      async (blank) => {
        await existingUser(blank);

        await t.login();

        await vi.waitFor(async () =>
          expect(await emailOf()).toBe('primary@example.com'),
        );
      },
    );

    it('기존 사용자의 이메일이 있으면 프로필 이메일이 비어 있어도 GitHub를 부르지 않고 바꾸지 않는다', async () => {
      await existingUser('mine@example.com');
      t.github.profile = { ...t.github.profile, email: null };

      await t.login();

      expect(t.github.calls.some((c) => c.startsWith('email:'))).toBe(false);
      expect(await emailOf()).toBe('mine@example.com');
    });

    it('이메일 조회가 끝나지 않아도 로그인 응답은 기다리지 않는다', async () => {
      t.github.profile = { ...t.github.profile, email: null };
      t.github.emailLookup = 'pending';

      const res = await t.login();

      expect(res.status).toBe(302);
      expect(res.location).toBe('https://blog.gamza.xyz');
      expect(authCookies(res)).toHaveLength(2);
      expect(await emailOf()).toBeNull();
    });

    it('인증된 주 이메일이 없어 조회가 실패해도 로그인은 성공하고 debug 로그만 남긴다', async () => {
      const debug = vi
        .spyOn(Logger.prototype, 'debug')
        .mockImplementation(() => {});
      t.github.profile = { ...t.github.profile, email: null };
      t.github.primaryEmail = null;

      const res = await t.login();

      expect(res.location).toBe('https://blog.gamza.xyz');
      expect(authCookies(res)).toHaveLength(2);
      await vi.waitFor(() => expect(debug).toHaveBeenCalledOnce());
      expect(String(debug.mock.calls[0][0])).toContain('g_1001');
      expect(warn).not.toHaveBeenCalled();
      expect(await emailOf()).toBeNull();
    });

    it('이메일 저장이 실패해도 로그인은 성공하고 경고에는 이메일 값을 싣지 않는다', async () => {
      t.github.profile = { ...t.github.profile, email: null };
      vi.spyOn(t.users, 'updateEmailIfEmpty').mockRejectedValueOnce(
        new Error('db down'),
      );

      const res = await t.login();

      expect(res.location).toBe('https://blog.gamza.xyz');
      expect(authCookies(res)).toHaveLength(2);
      await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
      const message = String(warn.mock.calls[0][0]);
      expect(message).toContain('g_1001');
      expect(message).toContain('db down');
      expect(message).not.toContain('primary@example.com');
      expect(message).not.toContain(GITHUB_TOKEN);
    });

    it('로그인이 실패하면 이메일 조회도 하지 않는다', async () => {
      t.github.profile = { ...t.github.profile, email: null };
      t.github.fail = 'profile';

      await t.login();

      expect(t.github.calls.some((c) => c.startsWith('email:'))).toBe(false);
    });
  });

  // 프로필 이미지가 없는 사용자에게 GitHub 아바타를 저장소에 복사해 잇는다(옛 GithubPostLoginHandler). 필요한지는 서비스가 DB를 보고 정한다.
  describe('로그인 뒤 프로필 이미지 보강', () => {
    const AVATAR = 'https://avatars.githubusercontent.com/u/1001';
    const attach = () => t.profileImages.attachGithubAvatarIfAbsent;

    it('새 사용자도 기존 사용자도 로그인할 때마다 프로필의 아바타 주소로 부른다', async () => {
      await t.login();
      await t.users.create({
        githubId: 'g_2002',
        role: 'USER',
        name: '다른 사람',
        nickname: 'other',
        email: 'other@example.com',
      });
      t.github.profile = { ...t.github.profile, id: 2002 };
      await t.login();

      await vi.waitFor(() => expect(attach()).toHaveBeenCalledTimes(2));
      expect(attach()).toHaveBeenNthCalledWith(1, 'g_1001', AVATAR);
      expect(attach()).toHaveBeenNthCalledWith(2, 'g_2002', AVATAR);
    });

    it('프로필에 아바타 주소가 없어도(null) 그대로 넘긴다. 없는 것으로 보는 일은 서비스가 한다', async () => {
      t.github.profile = { ...t.github.profile, avatarUrl: null };

      await t.login();

      await vi.waitFor(() =>
        expect(attach()).toHaveBeenCalledWith('g_1001', null),
      );
    });

    it('보강이 끝나지 않아도 로그인 응답은 기다리지 않는다', async () => {
      attach().mockReturnValue(new Promise(() => {}));

      const res = await t.login();

      expect(res.status).toBe(302);
      expect(res.location).toBe('https://blog.gamza.xyz');
      expect(authCookies(res)).toHaveLength(2);
    });

    it('보강이 실패해도 로그인은 성공하고, 경고에는 사용자와 이유만 싣는다', async () => {
      attach().mockRejectedValueOnce(
        new Error('이미지 저장소가 설정되지 않았다'),
      );

      const res = await t.login();

      expect(res.location).toBe('https://blog.gamza.xyz');
      expect(authCookies(res)).toHaveLength(2);
      await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
      const message = String(warn.mock.calls[0][0]);
      expect(message).toContain('g_1001');
      expect(message).toContain('이미지 저장소가 설정되지 않았다');
      expect(message).not.toContain(GITHUB_TOKEN);
    });

    // 옛 코드는 보강이 던지면 그 뒤의 토큰 저장을 건너뛰었다(같은 try 안, 개선 후보 16번과 같은 줄기). 새 코드는 셋이 서로 상관없다.
    it('보강이 실패해도 GitHub 토큰은 저장하고 이메일도 채운다', async () => {
      t.github.profile = { ...t.github.profile, email: null };
      attach().mockRejectedValueOnce(new Error('실패'));

      await t.login();

      await vi.waitFor(() =>
        expect(t.githubTokens.tokens.get('g_1001')).toBe(GITHUB_TOKEN),
      );
      await vi.waitFor(async () =>
        expect((await t.users.findByGithubId('g_1001'))?.email).toBe(
          'primary@example.com',
        ),
      );
    });

    it.each(['exchange', 'profile'] as const)(
      '로그인이 실패하면(%s) 부르지 않는다',
      async (step) => {
        t.github.fail = step;

        await t.login();

        expect(attach()).not.toHaveBeenCalled();
      },
    );
  });

  describe('로그인 뒤 GitHub 토큰 저장', () => {
    const saved = (githubId = 'g_1001') => t.githubTokens.tokens.get(githubId);

    it('새 사용자도 로그인하면 코드를 바꿔 받은 GitHub 토큰이 저장된다', async () => {
      const res = await t.login();

      expect(res.location).toBe('https://blog.gamza.xyz');
      await vi.waitFor(() => expect(saved()).toBe(GITHUB_TOKEN));
    });

    it('기존 사용자도 로그인할 때마다 저장하고, 이미 있으면 새 토큰으로 덮어쓴다', async () => {
      await t.users.create({
        githubId: 'g_1001',
        role: 'USER',
        name: '기존 이름',
        nickname: 'old-nick',
        email: 'old@example.com',
      });
      const save = vi.spyOn(t.githubTokens, 'save');
      const second = Buffer.alloc(8, 'n').toString('hex');

      await t.login();
      await vi.waitFor(() => expect(saved()).toBe(GITHUB_TOKEN));
      t.github.accessToken = second;
      await t.login();

      await vi.waitFor(() => expect(saved()).toBe(second));
      expect(save).toHaveBeenCalledTimes(2);
      expect(save).toHaveBeenNthCalledWith(1, 'g_1001', GITHUB_TOKEN);
      expect(save).toHaveBeenNthCalledWith(2, 'g_1001', second);
      expect(t.githubTokens.tokens.size).toBe(1);
    });

    it('이메일 보강과 상관없이 저장한다(이메일이 있어도, 없어도)', async () => {
      t.github.profile = { ...t.github.profile, email: null };

      await t.login();

      await vi.waitFor(() => expect(saved()).toBe(GITHUB_TOKEN));
    });

    it('토큰 저장이 끝나지 않아도 로그인 응답은 기다리지 않는다', async () => {
      vi.spyOn(t.githubTokens, 'save').mockReturnValue(new Promise(() => {}));

      const res = await t.login();

      expect(res.status).toBe(302);
      expect(res.location).toBe('https://blog.gamza.xyz');
      expect(authCookies(res)).toHaveLength(2);
    });

    it('토큰 저장이 실패해도 로그인은 성공하고, 경고에는 사용자와 이유만 싣고 토큰은 싣지 않는다', async () => {
      vi.spyOn(t.githubTokens, 'save').mockRejectedValueOnce(
        new Error('GitHub 토큰 암호화 키가 설정되지 않았습니다'),
      );

      const res = await t.login();

      expect(res.location).toBe('https://blog.gamza.xyz');
      expect(authCookies(res)).toHaveLength(2);
      await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
      const message = String(warn.mock.calls[0][0]);
      expect(message).toContain('g_1001');
      expect(message).toContain('암호화 키가 설정되지 않았습니다');
      expect(message).not.toContain(GITHUB_TOKEN);
    });

    // DB 라이브러리(Prisma)의 오류는 메시지에 호출 인자를 담을 수 있다. 저장하려던 암호문이 로그에 남지 않게 이름과 코드만 싣는다.
    it('DB 라이브러리 오류는 메시지를 싣지 않고 이름과 코드만 싣는다', async () => {
      const leaked = Buffer.alloc(24, 'x').toString('base64');
      class FakeDbError extends Error {
        readonly code = 'P2002';
        constructor(message: string) {
          super(message);
          this.name = 'PrismaClientKnownRequestError';
        }
      }
      vi.spyOn(t.githubTokens, 'save').mockRejectedValueOnce(
        new FakeDbError(
          `Invalid invocation: { encryptedAccessToken: '${leaked}' }`,
        ),
      );

      const res = await t.login();

      expect(res.location).toBe('https://blog.gamza.xyz');
      await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
      const message = String(warn.mock.calls[0][0]);
      expect(message).toContain('g_1001');
      expect(message).toContain('PrismaClientKnownRequestError(P2002)');
      expect(message).not.toContain(leaked);
      expect(message).not.toContain('encryptedAccessToken');
    });

    it.each(['exchange', 'profile'] as const)(
      '로그인이 실패하면(%s) 토큰을 저장하지 않는다',
      async (step) => {
        t.github.fail = step;
        const save = vi.spyOn(t.githubTokens, 'save');

        await t.login();

        expect(save).not.toHaveBeenCalled();
        expect(t.githubTokens.tokens.size).toBe(0);
      },
    );
  });

  describe('GET /login/oauth2/code/github (콜백) 실패', () => {
    // 실패하면 에러 화면 없이 시작 경로로 되돌린다(옛 Spring 기본 동작 추정). 쿠키도 사용자도 만들지 않는다.
    const expectFailure = async (
      res: Awaited<ReturnType<TestApp['login']>>,
    ) => {
      expect(res.status).toBe(302);
      expect(res.location).toBe(FAILURE);
      expect(authCookies(res)).toEqual([]);
      expect(await t.users.findByGithubId('g_1001')).toBeUndefined();
    };

    it('시작 없이(세션 없이) 콜백이 오면 GitHub를 부르지 않고 되돌린다', async () => {
      const res = await t.callback(`code=${CODE}&state=anything`);

      await expectFailure(res);
      expect(t.github.calls).toEqual([]);
    });

    it('state가 다르면 되돌린다(길이가 달라도 500이 아니다)', async () => {
      const { state, cookie } = await t.start();

      for (const wrong of [
        'x',
        `${state}x`,
        state.slice(0, -1),
        'a'.repeat(43),
      ]) {
        const res = await t.callback(`code=${CODE}&state=${wrong}`, cookie);
        await expectFailure(res);
      }
      expect(t.github.calls).toEqual([]);
    });

    it.each([
      ['code가 없다', (state: string) => `state=${state}`],
      ['code가 비었다', (state: string) => `code=&state=${state}`],
      ['state가 없다', () => `code=${CODE}`],
    ])('%s', async (_name, query) => {
      const { state, cookie } = await t.start();

      const res = await t.callback(query(state), cookie);

      await expectFailure(res);
      expect(t.github.calls).toEqual([]);
    });

    // 사용자가 승인 화면에서 취소하면 GitHub가 code 없이 ?error=access_denied로 돌려보낸다.
    it('사용자가 승인을 취소하면(error 쿼리) GitHub를 부르지 않고 되돌린다', async () => {
      const { state, cookie } = await t.start();

      const res = await t.callback(
        `error=access_denied&error_description=x&state=${state}`,
        cookie,
      );

      await expectFailure(res);
      expect(t.github.calls).toEqual([]);
    });

    // GitHub는 취소하면 code를 주지 않지만, 규칙은 "error가 있으면 실패"다(옛 Spring도 같다). code가 함께 와도 통과시키지 않는다.
    it('error 쿼리가 있으면 맞는 code·state가 함께 와도 되돌린다', async () => {
      const { state, cookie } = await t.start();

      const res = await t.callback(
        `code=${CODE}&state=${state}&error=access_denied`,
        cookie,
      );

      await expectFailure(res);
      expect(t.github.calls).toEqual([]);
    });

    it.each(['exchange', 'profile'] as const)(
      'GitHub %s 단계가 실패하면 되돌리고 사용자를 만들지 않는다',
      async (step) => {
        t.github.fail = step;

        const res = await t.login();

        await expectFailure(res);
      },
    );

    it('한 번 쓴 state는 다시 쓸 수 없다(성공한 뒤 같은 요청을 되풀이해도 되돌린다)', async () => {
      const { state, cookie } = await t.start();
      const query = `code=${CODE}&state=${state}`;
      const first = await t.callback(query, cookie);
      expect(first.location).toBe('https://blog.gamza.xyz');
      t.github.calls = [];

      const replay = await t.callback(query, cookie);

      expect(replay.location).toBe(FAILURE);
      expect(authCookies(replay)).toEqual([]);
      expect(t.github.calls).toEqual([]);
    });

    it('틀린 state로 시도했어도 그 세션의 state는 이미 지워진다', async () => {
      const { state, cookie } = await t.start();
      await t.callback(`code=${CODE}&state=wrong`, cookie);

      const res = await t.callback(`code=${CODE}&state=${state}`, cookie);

      await expectFailure(res);
      expect(t.github.calls).toEqual([]);
    });

    it('실패 원인은 로그에 남기되 code, state, 토큰은 싣지 않는다', async () => {
      const { state, cookie } = await t.start();
      await t.callback(`code=${CODE}&state=wrong`, cookie);
      t.github.fail = 'exchange';
      await t.login();

      expect(warn).toHaveBeenCalledTimes(2);
      for (const [message] of warn.mock.calls) {
        expect(String(message)).toContain('GitHub 로그인 실패');
        expect(String(message)).not.toContain(CODE);
        expect(String(message)).not.toContain(state);
        expect(String(message)).not.toContain(GITHUB_TOKEN);
        expect(String(message)).not.toContain(CLIENT_SECRET);
      }
    });
  });

  describe('명세와 설정', () => {
    it('두 경로는 OpenAPI 명세에 나오지 않는다', () => {
      const paths = Object.keys(
        SwaggerModule.createDocument(t.app, new DocumentBuilder().build())
          .paths,
      );

      expect(paths).toContain('/api/auth/reissue'); // 다른 컨트롤러는 나온다
      expect(
        paths.filter((p) => p.startsWith('/oauth2') || p.startsWith('/login')),
      ).toEqual([]);
    });
  });
});

describe('GitHub 로그인 설정', () => {
  let t: TestApp;

  afterEach(async () => {
    await t.app.close();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('허용 목록과 도메인 접미사를 환경변수로 바꿀 수 있다', async () => {
    t = await createApp({
      OAUTH_ALLOWED_LOCATIONS: 'blog,dev',
      OAUTH_REDIRECT_DOMAIN_SUFFIX: 'example.org',
    });

    // 허용 목록의 값(dev)이 기본값(blog)과 달라야 정리(공백·대소문자)와 첫 값 선택이 실제로 동작하는지 구분된다.
    expect((await t.login('&location=%20Dev%20')).location).toBe(
      'https://dev.example.org',
    );
    expect((await t.login('&location=dev&location=blog')).location).toBe(
      'https://dev.example.org',
    );
    expect((await t.login('&location=blog&location=dev')).location).toBe(
      'https://blog.example.org',
    );
    expect((await t.login('&location=preview')).location).toBe(
      'https://blog.example.org',
    );
  });

  // OAuth 앱을 만들기 전에도 서버는 뜬다(M3-1). 이때 시작 경로를 부르면 잘못된 주소로 보내지 않고 500이 된다.
  // 실패를 시작 경로로 되돌리는 방식(자기 자신으로의 이동)을 쓰면 끝없이 이동하므로 던지게 둔다.
  it('GITHUB_* 값이 없으면 시작 경로는 500 C004이고 세션 쿠키도 만들지 않는다', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    t = await createApp({
      GITHUB_CLIENT_ID: '',
      GITHUB_CLIENT_SECRET: '',
      GITHUB_REDIRECT_URI: '',
    });

    const { res } = await t.start();

    expect(res.status).toBe(500);
    expect(JSON.parse(res.text)).toMatchObject({ code: 'C004' });
    expect(res.setCookies).toEqual([]);
  });
});
