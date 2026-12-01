import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { FetchGithubClient } from './fetch-github-client.js';
import { GithubHttpError } from './github-client.js';

// 시험용 가짜 값. 비밀값은 파일에 적지 않고 계산한다.
const CLIENT_SECRET = Buffer.alloc(8, 's').toString('hex');
const TOKEN = Buffer.alloc(8, 't').toString('hex');
const CODE = Buffer.alloc(4, 'c').toString('hex');
const settings = {
  GITHUB_CLIENT_ID: 'test-client-id',
  GITHUB_CLIENT_SECRET: CLIENT_SECRET,
  GITHUB_REDIRECT_URI: 'http://localhost:3000/login/oauth2/code/github',
};
const newClient = (values: Partial<EnvironmentVariables> = settings) =>
  new FetchGithubClient(new ConfigService<EnvironmentVariables>(values));

// 전역 fetch를 가짜로 바꿔서 GitHub를 실제로 부르지 않는다. 응답은 한 번 읽으면 비므로 시험마다 새로 만든다.
const fetchMock = vi.fn<typeof fetch>();
const reply = (body: unknown, status = 200) =>
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify(body), { status }),
  );
// index번째로 보낸 요청(0부터)의 주소와 설정. 주지 않으면 마지막 요청이다.
const sent = (index = fetchMock.mock.calls.length - 1) => {
  const [url, init] = fetchMock.mock.calls[index] ?? [];
  // 시험 대상은 주소를 문자열로 넘긴다. Request 객체는 오지 않는다.
  // oxlint-disable-next-line typescript/no-base-to-string
  return { url: String(url), init: init ?? {} };
};
// 요청 본문(JSON 문자열)을 풀어서 준다.
const bodyOf = (init: RequestInit) =>
  JSON.parse(init.body as string) as Record<string, unknown>;
// 응답 본문이 없는 성공(204 등).
const replyEmpty = (status: number) =>
  fetchMock.mockResolvedValueOnce(new Response(null, { status }));
// 던진 오류 자체를 꺼낸다(상태 코드를 볼 때 쓴다).
const errorOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (e) {
    return e;
  }
  throw new Error('던지지 않았다');
};
// 오류 메시지를 꺼내 보는 도구(던져야 하는 시험에서 쓴다).
const messageOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('던지지 않았다');
};

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe('FetchGithubClient', () => {
  describe('exchangeCode', () => {
    it('code를 토큰으로 바꾸는 요청을 GitHub에 보낸다', async () => {
      reply({ access_token: TOKEN, token_type: 'bearer' });

      await expect(newClient().exchangeCode(CODE)).resolves.toBe(TOKEN);

      const { url, init } = sent();
      expect(url).toBe('https://github.com/login/oauth/access_token');
      expect(init.method).toBe('POST');
      expect(init.headers).toMatchObject({
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      });
      const form = init.body as URLSearchParams;
      expect(Object.fromEntries(form)).toEqual({
        client_id: settings.GITHUB_CLIENT_ID,
        client_secret: CLIENT_SECRET,
        code: CODE,
        redirect_uri: settings.GITHUB_REDIRECT_URI,
      });
      // 제한 시간이 걸려 있어야 GitHub가 느릴 때 로그인이 매달리지 않는다.
      expect(init.signal).toBeInstanceOf(AbortSignal);
    });

    // GitHub는 code가 틀려도 HTTP 200으로 답한다. 옛 코드도 access_token이 없으면 실패로 다뤘다.
    it('200이어도 본문에 error가 있으면 던진다', async () => {
      reply({ error: 'bad_verification_code', error_description: 'x' });

      await expect(newClient().exchangeCode(CODE)).rejects.toThrow(
        'bad_verification_code',
      );
    });

    it.each([{}, { access_token: '' }, { access_token: 1 }, [], null])(
      'access_token이 없거나 문자열이 아니면 던진다 %j',
      async (body) => {
        reply(body);

        await expect(newClient().exchangeCode(CODE)).rejects.toThrow(
          '액세스 토큰 요청 실패',
        );
      },
    );

    it('HTTP 오류면 던진다', async () => {
      reply({}, 500);

      await expect(newClient().exchangeCode(CODE)).rejects.toThrow('HTTP 500');
    });

    it('fetch 자체가 실패하면(제한 시간 등) 그대로 던진다', async () => {
      fetchMock.mockRejectedValueOnce(new Error('timeout'));

      await expect(newClient().exchangeCode(CODE)).rejects.toThrow('timeout');
    });

    it('환경변수가 비어 있으면 GitHub를 부르지 않고 던진다', async () => {
      await expect(newClient({}).exchangeCode(CODE)).rejects.toThrow(
        'GITHUB_*',
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('오류 메시지에 비밀값과 code를 싣지 않는다', async () => {
      reply({ error: 'bad_verification_code' });
      const bodyError = await messageOf(newClient().exchangeCode(CODE));
      reply({}, 401);
      const httpError = await messageOf(newClient().exchangeCode(CODE));

      for (const message of [bodyError, httpError]) {
        expect(message).not.toContain(CLIENT_SECRET);
        expect(message).not.toContain(CODE);
      }
    });
  });

  describe('fetchProfile', () => {
    it('토큰으로 프로필을 요청하고 쓰는 필드만 돌려준다', async () => {
      reply({
        id: 12345,
        login: 'octocat',
        name: 'The Octocat',
        email: 'octo@example.com',
        avatar_url: 'https://avatars.githubusercontent.com/u/12345',
        followers: 99, // 쓰지 않는 필드는 버린다.
      });

      await expect(newClient().fetchProfile(TOKEN)).resolves.toEqual({
        id: 12345,
        login: 'octocat',
        name: 'The Octocat',
        email: 'octo@example.com',
        avatarUrl: 'https://avatars.githubusercontent.com/u/12345',
      });

      const { url, init } = sent();
      expect(url).toBe('https://api.github.com/user');
      expect(init.headers).toMatchObject({
        Authorization: `Bearer ${TOKEN}`,
        Accept: 'application/json',
      });
      expect(init.signal).toBeInstanceOf(AbortSignal);
    });

    // 이름·이메일을 비공개로 둔 사용자는 GitHub가 null로 준다. 옛 코드도 null을 그대로 다뤘다.
    it('비공개 필드는 null로 돌려준다', async () => {
      reply({ id: 1, login: 'octocat', name: null, email: null });

      await expect(newClient().fetchProfile(TOKEN)).resolves.toEqual({
        id: 1,
        login: 'octocat',
        name: null,
        email: null,
        avatarUrl: null,
      });
    });

    // id가 없는 채로 통과시키면 "g_undefined" 사용자가 만들어진다.
    it.each([
      { login: 'octocat' },
      { id: 1 },
      { id: '1', login: 'octocat' },
      [],
      null,
    ])('id나 login이 없거나 타입이 틀리면 던진다 %j', async (body) => {
      reply(body);

      await expect(newClient().fetchProfile(TOKEN)).rejects.toThrow(
        '형식이 올바르지 않습니다',
      );
    });

    it('HTTP 오류면 던지고 메시지에 토큰을 싣지 않는다', async () => {
      reply({ message: 'Bad credentials' }, 401);

      const message = await messageOf(newClient().fetchProfile(TOKEN));

      expect(message).toContain('HTTP 401');
      expect(message).not.toContain(TOKEN);
    });
  });

  describe('fetchPrimaryEmail', () => {
    it('토큰으로 이메일 목록을 요청하고 주 이메일을 돌려준다', async () => {
      reply([
        { email: 'other@example.com', primary: false, verified: true },
        { email: 'main@example.com', primary: true, verified: true },
      ]);

      await expect(newClient().fetchPrimaryEmail(TOKEN)).resolves.toBe(
        'main@example.com',
      );

      const { url, init } = sent();
      expect(url).toBe('https://api.github.com/user/emails');
      expect(init.headers).toMatchObject({
        Authorization: `Bearer ${TOKEN}`,
        Accept: 'application/json',
      });
      expect(init.signal).toBeInstanceOf(AbortSignal);
    });

    // 옛 코드는 primary와 verified를 둘 다 만족하는 것만 골랐다.
    it('주 이메일이어도 인증되지 않았거나, 인증됐어도 주 이메일이 아니면 고르지 않는다', async () => {
      reply([
        { email: 'unverified@example.com', primary: true, verified: false },
        { email: 'secondary@example.com', primary: false, verified: true },
      ]);

      await expect(newClient().fetchPrimaryEmail(TOKEN)).rejects.toThrow(
        '주 이메일',
      );
    });

    it.each([[], {}, null, [{ primary: true, verified: true }]])(
      '쓸 수 있는 이메일이 없으면 던진다 %j',
      async (body) => {
        reply(body);

        await expect(newClient().fetchPrimaryEmail(TOKEN)).rejects.toThrow(
          '주 이메일',
        );
      },
    );

    it('HTTP 오류면 던진다(user:email 권한이 없을 때 등)', async () => {
      reply({ message: 'Not Found' }, 404);

      await expect(newClient().fetchPrimaryEmail(TOKEN)).rejects.toThrow(
        'HTTP 404',
      );
    });
  });

  describe('GithubHttpError', () => {
    it('상태 코드를 담고 메시지에는 무엇을 하다 실패했는지와 상태만 싣는다', () => {
      const error = new GithubHttpError('GitHub 파일 조회', 404);

      expect(error).toBeInstanceOf(Error);
      expect(error.status).toBe(404);
      expect(error.name).toBe('GithubHttpError');
      expect(error.message).toBe('GitHub 파일 조회 실패: HTTP 404');
    });
  });

  // 옛 GithubTokenValidator: GET /user가 2xx면 유효, 401이면 무효, 다른 오류는 그대로 던진다.
  describe('isTokenValid', () => {
    it('GET /user로 확인하고 2xx면 true다', async () => {
      reply({ login: 'octocat' });

      await expect(newClient().isTokenValid(TOKEN)).resolves.toBe(true);

      expect(fetchMock).toHaveBeenCalledOnce();
      const { url, init } = sent();
      expect(url).toBe('https://api.github.com/user');
      expect(init.method).toBe('GET');
      expect(init.headers).toMatchObject({
        Authorization: `Bearer ${TOKEN}`,
        Accept: 'application/json',
      });
      expect(init.signal).toBeInstanceOf(AbortSignal);
    });

    it('본문이 없는 2xx(204)도 true다', async () => {
      replyEmpty(204);

      await expect(newClient().isTokenValid(TOKEN)).resolves.toBe(true);
    });

    // 취소되거나 만료된 토큰이다. 글을 올릴 수 없다(5c가 GITHUB_OAUTH_TOKEN_INVALID로 바꾼다).
    it('401이면 false다', async () => {
      reply({ message: 'Bad credentials' }, 401);

      await expect(newClient().isTokenValid(TOKEN)).resolves.toBe(false);
    });

    // 옛 코드는 401만 "무효"로 보고 나머지는 그대로 던졌다. GitHub가 아프거나 제한에 걸린 것을 "토큰이 틀림"으로 오해하지 않는다.
    it.each([403, 404, 429, 500, 503])(
      '%d는 판단하지 않고 상태를 담아 던진다',
      async (status) => {
        reply({ message: 'x' }, status);

        const error = await errorOf(newClient().isTokenValid(TOKEN));

        expect(error).toBeInstanceOf(GithubHttpError);
        expect((error as GithubHttpError).status).toBe(status);
        expect((error as Error).message).toContain(`HTTP ${status}`);
        expect((error as Error).message).not.toContain(TOKEN);
      },
    );

    it('fetch 자체가 실패하면(제한 시간 등) 그대로 던진다', async () => {
      fetchMock.mockRejectedValueOnce(new Error('timeout'));

      await expect(newClient().isTokenValid(TOKEN)).rejects.toThrow('timeout');
    });
  });

  describe('저장소와 파일 쓰기', () => {
    const OWNER = 'octocat';
    const REPO = 'GamzaTechBlog';
    const CONTENT = '# 제목\n본문 🚀\n';
    const SHA = 'a1b2c3';
    const COMMIT = 'c0ffee';
    // 한글이 든 경로. "/"는 그대로 두고 조각마다 퍼센트 인코딩한다.
    const FILE_PATH = 'PotatoStudy/스프링/12-제목_테스트.md';
    const FILE_URL =
      'https://api.github.com/repos/octocat/GamzaTechBlog/contents/PotatoStudy/%EC%8A%A4%ED%94%84%EB%A7%81/12-%EC%A0%9C%EB%AA%A9_%ED%85%8C%EC%8A%A4%ED%8A%B8.md';
    const MESSAGE = 'Add: [스프링] 제목';

    // 옛 GithubApiClient의 README 텍스트 블록이다(글자 하나까지 같다. 끝의 줄바꿈 포함).
    const readme = (createdOn: string) => `# GamzaTechBlog

![GamzaTechBlog](https://img.shields.io/badge/Origin-GamzaTechBlog-blueviolet?style=flat-square)

이 저장소는 GamzaTechBlog 서비스에 의해 생성되었습니다.

- 생성일: ${createdOn}
- 기술/프로젝트/학습 기록을 자유롭게 작성해보세요! 🚀

---

## ✏️ 사용 예시

- 마크다운, 코드블록, 이미지 등 자유롭게 활용 가능
- 불필요한 파일은 언제든 삭제/수정할 수 있습니다

---

Powered by GamzaTechBlog
`;

    // 모든 요청에 붙어야 하는 것: 토큰, JSON, 제한 시간. 본문이 있는 요청은 JSON으로 보낸다.
    const expectAuthorized = (init: RequestInit, withBody: boolean) => {
      expect(init.headers).toMatchObject({
        Authorization: `Bearer ${TOKEN}`,
        Accept: 'application/json',
        ...(withBody ? { 'Content-Type': 'application/json' } : {}),
      });
      expect(init.signal).toBeInstanceOf(AbortSignal);
    };

    describe('createOrUpdateFile', () => {
      it('파일이 없으면(조회 404) sha 없이 만들고 커밋 sha를 돌려준다', async () => {
        reply({ message: 'Not Found' }, 404);
        reply({ content: {}, commit: { sha: COMMIT } }, 201);

        await expect(
          newClient().createOrUpdateFile(
            TOKEN,
            OWNER,
            REPO,
            FILE_PATH,
            MESSAGE,
            CONTENT,
          ),
        ).resolves.toBe(COMMIT);

        expect(fetchMock).toHaveBeenCalledTimes(2);
        const get = sent(0);
        expect(get.url).toBe(FILE_URL);
        expect(get.init.method).toBe('GET');
        expectAuthorized(get.init, false);
        const put = sent(1);
        expect(put.url).toBe(FILE_URL);
        expect(put.init.method).toBe('PUT');
        expectAuthorized(put.init, true);
        expect(bodyOf(put.init)).toEqual({
          message: MESSAGE,
          content: Buffer.from(CONTENT, 'utf8').toString('base64'),
        });
      });

      it('파일이 이미 있으면 그 sha를 붙여 덮어쓴다', async () => {
        reply({ sha: SHA, name: '12-제목_테스트.md' });
        reply({ commit: { sha: COMMIT } });

        await expect(
          newClient().createOrUpdateFile(
            TOKEN,
            OWNER,
            REPO,
            FILE_PATH,
            MESSAGE,
            CONTENT,
          ),
        ).resolves.toBe(COMMIT);

        expect(bodyOf(sent(1).init)).toMatchObject({ sha: SHA });
      });

      it('한글과 이모지가 든 내용을 UTF-8로 Base64 인코딩해 보낸다', async () => {
        reply({}, 404);
        reply({ commit: { sha: COMMIT } });

        await newClient().createOrUpdateFile(
          TOKEN,
          OWNER,
          REPO,
          FILE_PATH,
          MESSAGE,
          CONTENT,
        );

        const sentContent = bodyOf(sent(1).init).content as string;
        expect(Buffer.from(sentContent, 'base64').toString('utf8')).toBe(
          CONTENT,
        );
      });

      it('소유자와 저장소 이름도 주소에 맞게 인코딩한다', async () => {
        reply({}, 404);
        reply({ commit: { sha: COMMIT } });

        await newClient().createOrUpdateFile(
          TOKEN,
          '소유 자',
          'repo/x',
          'a.md',
          MESSAGE,
          CONTENT,
        );

        expect(sent(0).url).toBe(
          'https://api.github.com/repos/%EC%86%8C%EC%9C%A0%20%EC%9E%90/repo%2Fx/contents/a.md',
        );
      });

      // 옛 코드는 404만 무시했다. 403 같은 다른 오류에서 "새 파일"로 오해해 덮어쓰면 안 된다.
      it.each([401, 403, 500])(
        '조회가 404가 아닌 오류(%d)면 던지고 저장하지 않는다',
        async (status) => {
          reply({ message: 'x' }, status);

          const error = await errorOf(
            newClient().createOrUpdateFile(
              TOKEN,
              OWNER,
              REPO,
              FILE_PATH,
              MESSAGE,
              CONTENT,
            ),
          );

          expect(error).toBeInstanceOf(GithubHttpError);
          expect((error as GithubHttpError).status).toBe(status);
          expect(fetchMock).toHaveBeenCalledOnce();
        },
      );

      it('조회 응답에 sha가 없으면 던지고 저장하지 않는다', async () => {
        reply({ name: 'x' });

        await expect(
          newClient().createOrUpdateFile(
            TOKEN,
            OWNER,
            REPO,
            FILE_PATH,
            MESSAGE,
            CONTENT,
          ),
        ).rejects.toThrow('형식이 올바르지 않습니다');
        expect(fetchMock).toHaveBeenCalledOnce();
      });

      it.each([409, 422, 500])(
        '저장이 실패(%d)하면 상태를 담아 던지고 메시지에 토큰과 내용을 싣지 않는다',
        async (status) => {
          reply({}, 404);
          reply({ message: CONTENT }, status);

          const error = await errorOf(
            newClient().createOrUpdateFile(
              TOKEN,
              OWNER,
              REPO,
              FILE_PATH,
              MESSAGE,
              CONTENT,
            ),
          );

          expect(error).toBeInstanceOf(GithubHttpError);
          expect((error as GithubHttpError).status).toBe(status);
          const message = (error as Error).message;
          expect(message).not.toContain(TOKEN);
          expect(message).not.toContain('본문');
        },
      );

      it.each([{}, { commit: {} }, { commit: { sha: 1 } }, [], null])(
        '저장 응답에 커밋 sha가 없으면 던진다 %j',
        async (body) => {
          reply({}, 404);
          reply(body);

          await expect(
            newClient().createOrUpdateFile(
              TOKEN,
              OWNER,
              REPO,
              FILE_PATH,
              MESSAGE,
              CONTENT,
            ),
          ).rejects.toThrow('형식이 올바르지 않습니다');
        },
      );
    });

    describe('deleteFile', () => {
      it('파일의 sha를 읽어 그 sha로 지우고 커밋 sha를 돌려준다', async () => {
        reply({ sha: SHA });
        reply({ commit: { sha: COMMIT } });

        await expect(
          newClient().deleteFile(TOKEN, OWNER, REPO, FILE_PATH, MESSAGE),
        ).resolves.toBe(COMMIT);

        expect(fetchMock).toHaveBeenCalledTimes(2);
        const get = sent(0);
        expect(get.url).toBe(FILE_URL);
        expect(get.init.method).toBe('GET');
        expectAuthorized(get.init, false);
        const del = sent(1);
        expect(del.url).toBe(FILE_URL);
        expect(del.init.method).toBe('DELETE');
        expectAuthorized(del.init, true);
        expect(bodyOf(del.init)).toEqual({ message: MESSAGE, sha: SHA });
      });

      // 옛 PostProcessingService가 NotFound만 따로 잡아 "이미 없는 파일"로 무시한다. 그래서 404를 알아볼 수 있게 던진다.
      it('파일이 없으면(404) 상태 404인 오류를 던지고 지우는 요청은 보내지 않는다', async () => {
        reply({ message: 'Not Found' }, 404);

        const error = await errorOf(
          newClient().deleteFile(TOKEN, OWNER, REPO, FILE_PATH, MESSAGE),
        );

        expect(error).toBeInstanceOf(GithubHttpError);
        expect((error as GithubHttpError).status).toBe(404);
        expect(fetchMock).toHaveBeenCalledOnce();
      });

      it('조회가 다른 오류(403)면 던지고 지우지 않는다', async () => {
        reply({ message: 'x' }, 403);

        const error = await errorOf(
          newClient().deleteFile(TOKEN, OWNER, REPO, FILE_PATH, MESSAGE),
        );

        expect((error as GithubHttpError).status).toBe(403);
        expect(fetchMock).toHaveBeenCalledOnce();
      });

      it('조회 응답에 sha가 없으면 던지고 지우지 않는다', async () => {
        reply([{ sha: SHA }]);

        await expect(
          newClient().deleteFile(TOKEN, OWNER, REPO, FILE_PATH, MESSAGE),
        ).rejects.toThrow('형식이 올바르지 않습니다');
        expect(fetchMock).toHaveBeenCalledOnce();
      });

      it('지우기가 실패(409)하면 상태를 담아 던진다', async () => {
        reply({ sha: SHA });
        reply({ message: 'x' }, 409);

        const error = await errorOf(
          newClient().deleteFile(TOKEN, OWNER, REPO, FILE_PATH, MESSAGE),
        );

        expect(error).toBeInstanceOf(GithubHttpError);
        expect((error as GithubHttpError).status).toBe(409);
        expect((error as Error).message).not.toContain(TOKEN);
      });

      it('지우기 응답에 커밋 sha가 없으면 던진다', async () => {
        reply({ sha: SHA });
        reply({ content: null });

        await expect(
          newClient().deleteFile(TOKEN, OWNER, REPO, FILE_PATH, MESSAGE),
        ).rejects.toThrow('형식이 올바르지 않습니다');
      });
    });

    describe('createRepositoryIfNotExists', () => {
      const run = () =>
        newClient().createRepositoryIfNotExists(TOKEN, OWNER, REPO);

      it('내 저장소 목록에 같은 이름이 있으면 아무것도 만들지 않는다', async () => {
        reply([{ name: 'other' }, { name: REPO }]);

        await expect(run()).resolves.toBeUndefined();

        expect(fetchMock).toHaveBeenCalledOnce();
        const { url, init } = sent();
        expect(url).toBe('https://api.github.com/user/repos?type=owner');
        expect(init.method).toBe('GET');
        expectAuthorized(init, false);
      });

      // 옛 코드는 equals로 비교했다. 대소문자가 다르거나 이름이 일부만 겹치면 "없음"이다.
      it('이름이 정확히 같아야 있는 것으로 본다(대소문자·일부 겹침은 없음)', async () => {
        reply([{ name: 'gamzatechblog' }, { name: 'GamzaTechBlog-old' }]);
        reply({ name: REPO }, 201);
        reply({}, 404);
        reply({ commit: { sha: COMMIT } }, 201);

        await run();

        expect(fetchMock).toHaveBeenCalledTimes(4);
      });

      it('없으면 이름만 보내 저장소를 만들고 README.md를 커밋한다', async () => {
        reply([{ name: 'other' }]);
        reply({ name: REPO }, 201);
        reply({ message: 'Not Found' }, 404);
        reply({ commit: { sha: COMMIT } }, 201);

        await run();

        // 1) 목록 2) 저장소 만들기 3) README 있는지 조회 4) README 커밋
        expect(fetchMock).toHaveBeenCalledTimes(4);
        const create = sent(1);
        expect(create.url).toBe('https://api.github.com/user/repos');
        expect(create.init.method).toBe('POST');
        expectAuthorized(create.init, true);
        // 이름만 보낸다. private를 주지 않아 공개 저장소가 된다(옛 동작).
        expect(bodyOf(create.init)).toEqual({ name: REPO });

        const readmeLookup = sent(2);
        const readmePut = sent(3);
        const readmeUrl =
          'https://api.github.com/repos/octocat/GamzaTechBlog/contents/README.md';
        expect(readmeLookup.url).toBe(readmeUrl);
        expect(readmePut.url).toBe(readmeUrl);
        expect(readmePut.init.method).toBe('PUT');
        const put = bodyOf(readmePut.init);
        expect(put.message).toBe('Initialize repository with README');
        expect(put).not.toHaveProperty('sha');
        const text = Buffer.from(put.content as string, 'base64').toString(
          'utf8',
        );
        expect(text).toMatch(/^# GamzaTechBlog\n/);
      });

      describe('README 내용', () => {
        afterEach(() => {
          vi.useRealTimers();
        });

        // UTC로는 12월 1일 16시지만 서울은 12월 2일 01시다. 옛 LocalDate.now()와 같은 날짜가 들어가야 한다.
        it('옛 코드와 같은 글이고 생성일은 서울 날짜다', async () => {
          vi.useFakeTimers({ toFake: ['Date'] });
          vi.setSystemTime(new Date('2026-12-01T16:00:00Z'));
          reply([]);
          reply({}, 201);
          reply({}, 404);
          reply({ commit: { sha: COMMIT } });

          await run();

          const put = bodyOf(sent(3).init);
          expect(
            Buffer.from(put.content as string, 'base64').toString('utf8'),
          ).toBe(readme('2026-12-02'));
        });
      });

      it('이미 README.md가 있는 저장소라도(만든 직후에 생긴 경우) sha를 붙여 덮어쓴다', async () => {
        reply([]);
        reply({}, 201);
        reply({ sha: SHA });
        reply({ commit: { sha: COMMIT } });

        await run();

        expect(bodyOf(sent(3).init)).toMatchObject({ sha: SHA });
      });

      it.each([401, 403, 500])(
        '목록 조회가 실패(%d)하면 던지고 아무것도 만들지 않는다',
        async (status) => {
          reply({ message: 'x' }, status);

          const error = await errorOf(run());

          expect(error).toBeInstanceOf(GithubHttpError);
          expect((error as GithubHttpError).status).toBe(status);
          expect(fetchMock).toHaveBeenCalledOnce();
        },
      );

      it.each([{}, null, 'text'])(
        '목록 응답이 배열이 아니면(%j) 던지고 만들지 않는다',
        async (body) => {
          reply(body);

          await expect(run()).rejects.toThrow('형식이 올바르지 않습니다');
          expect(fetchMock).toHaveBeenCalledOnce();
        },
      );

      // 옛 코드는 목록의 첫 페이지(30개)만 본다. 그 밖에 같은 이름이 있으면 만들기가 실패한다(개선 후보 46번).
      it('저장소 만들기가 실패(422: 같은 이름이 이미 있음)하면 던지고 README는 올리지 않는다', async () => {
        reply([{ name: 'other' }]);
        reply({ message: 'name already exists on this account' }, 422);

        const error = await errorOf(run());

        expect(error).toBeInstanceOf(GithubHttpError);
        expect((error as GithubHttpError).status).toBe(422);
        expect(fetchMock).toHaveBeenCalledTimes(2);
      });

      it('README 커밋이 실패하면 던진다(저장소는 이미 만들어진 뒤다)', async () => {
        reply([]);
        reply({}, 201);
        reply({}, 404);
        reply({ message: 'x' }, 500);

        const error = await errorOf(run());

        expect(error).toBeInstanceOf(GithubHttpError);
        expect((error as GithubHttpError).status).toBe(500);
        expect(fetchMock).toHaveBeenCalledTimes(4);
      });

      it('오류 메시지에 토큰을 싣지 않는다', async () => {
        reply({}, 401);

        expect(await messageOf(run())).not.toContain(TOKEN);
      });
    });
  });
});
