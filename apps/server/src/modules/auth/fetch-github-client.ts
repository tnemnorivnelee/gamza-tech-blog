import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { kstWallClockNow } from '../../common/local-date-time.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import {
  GithubClient,
  GithubHttpError,
  type GithubProfile,
} from './github-client.js';

const TOKEN_URL = 'https://github.com/login/oauth/access_token';
const API_URL = 'https://api.github.com';
const PROFILE_URL = `${API_URL}/user`;
const EMAILS_URL = `${API_URL}/user/emails`;
const REPOS_URL = `${API_URL}/user/repos`;

// 새로 만든 저장소의 첫 커밋 README다. 옛 GithubApiClient의 텍스트 블록과 글자 하나까지 같다(끝의 줄바꿈 포함).
// 생성일은 옛 코드의 LocalDate.now()다. 옛 서버의 시간대는 알 수 없어 서울로 추정해 서울 날짜를 쓴다.
const readmeOf = (repoName: string, createdOn: string) => `# ${repoName}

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

// 파일 주소. 경로는 "/"로 나눈 조각마다 퍼센트 인코딩한다(한글 파일 이름이 들어간다). "/"는 그대로 둔다.
// 옛 Spring의 encode와 글자 처리가 조금 다르지만, 경로는 \w·한글·"-"·"."·"/"만 쓰므로 결과가 같다.
const contentsUrl = (owner: string, repoName: string, path: string) =>
  `${API_URL}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/contents/${path
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/')}`;

// 옛 OAuth2ClientConfig는 연결 2초, 응답 5초로 제한했다. fetch는 둘을 나눌 수 없어 요청 전체를 5초로 하나만 둔다.
// 시간이 지나면 fetch가 던져서 로그인 실패가 된다(GitHub가 느릴 때 요청이 매달리지 않는다).
const TIMEOUT_MS = 5000;

// 외부 서버의 응답은 믿지 않고 모양을 확인한다(신뢰 경계). isRecord와 text는 그 확인에 쓰는 작은 도구다.
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;

// 옛 GithubApiClient(로그인, 저장소와 파일 쓰기)와 GithubTokenValidator의 확인 요청을 내장 fetch로 옮긴 구현이다.
// 시험은 전역 fetch를 가짜로 바꿔서 확인한다.
// 오류 메시지에는 토큰·비밀값·code·파일 내용을 싣지 않는다(상태 코드와 GitHub의 오류 이름만 싣는다).
@Injectable()
export class FetchGithubClient extends GithubClient {
  constructor(private readonly config: ConfigService<EnvironmentVariables>) {
    super();
  }

  async exchangeCode(code: string): Promise<string> {
    const clientId = this.config.get('GITHUB_CLIENT_ID', { infer: true });
    const clientSecret = this.config.get('GITHUB_CLIENT_SECRET', {
      infer: true,
    });
    const redirectUri = this.config.get('GITHUB_REDIRECT_URI', { infer: true });
    // 운영이 아니면 비워 둘 수 있다(M3-1까지는 OAuth 앱 없이도 서버가 뜬다). 비어 있는 채로 부르면 여기서 막는다.
    if (!clientId || !clientSecret || !redirectUri) {
      throw new Error('GitHub OAuth 환경변수(GITHUB_*)가 설정되지 않았습니다');
    }

    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`GitHub 액세스 토큰 요청 실패: HTTP ${res.status}`);
    }
    // GitHub는 code가 틀려도 HTTP 200으로 답하고 본문에 error를 담는다. 옛 코드처럼 access_token이 없으면 실패다.
    const body: unknown = await res.json();
    const accessToken = isRecord(body) ? text(body.access_token) : null;
    if (!accessToken) {
      const reason = isRecord(body) ? text(body.error) : null;
      throw new Error(
        `GitHub 액세스 토큰 요청 실패: ${reason ?? 'access_token이 없습니다'}`,
      );
    }
    return accessToken;
  }

  async fetchProfile(accessToken: string): Promise<GithubProfile> {
    const body = await this.get(PROFILE_URL, accessToken, 'GitHub 프로필 조회');
    // id가 없는 채로 통과시키면 "g_undefined" 사용자가 만들어진다. 최소한만 확인한다.
    if (
      !isRecord(body) ||
      typeof body.id !== 'number' ||
      typeof body.login !== 'string'
    ) {
      throw new Error('GitHub 프로필 응답 형식이 올바르지 않습니다');
    }
    return {
      id: body.id,
      login: body.login,
      name: text(body.name),
      email: text(body.email),
      avatarUrl: text(body.avatar_url),
    };
  }

  async fetchPrimaryEmail(accessToken: string): Promise<string> {
    const body = await this.get(EMAILS_URL, accessToken, 'GitHub 이메일 조회');
    if (Array.isArray(body)) {
      // 옛 코드와 같다: 주 이메일이면서 인증된 첫 번째 것.
      for (const entry of body as unknown[]) {
        if (
          isRecord(entry) &&
          entry.primary === true &&
          entry.verified === true &&
          typeof entry.email === 'string'
        ) {
          return entry.email;
        }
      }
    }
    throw new Error('GitHub 주 이메일(인증됨)을 찾을 수 없습니다');
  }

  // 옛 GithubTokenValidator의 확인 요청이다. 401만 "무효"이고 다른 실패는 판단하지 않고 던진다(GitHub가 잠깐 아픈 것일 수 있다).
  async isTokenValid(accessToken: string): Promise<boolean> {
    const res = await this.send('GET', PROFILE_URL, accessToken);
    // 본문을 읽지 않아도 연결이 풀리게 닫는다.
    await res.body?.cancel();
    if (res.ok) return true;
    if (res.status === 401) return false;
    throw new GithubHttpError('GitHub 토큰 확인', res.status);
  }

  async createRepositoryIfNotExists(
    accessToken: string,
    owner: string,
    repoName: string,
  ): Promise<void> {
    // 옛 코드와 같다: 목록의 첫 페이지(기본 30개)만 보고 이름이 같은 저장소가 있는지 정한다(개선 후보 46번).
    const list = await this.send('GET', `${REPOS_URL}?type=owner`, accessToken);
    if (!list.ok)
      throw new GithubHttpError('GitHub 저장소 목록 조회', list.status);
    const repos: unknown = await list.json();
    if (!Array.isArray(repos)) {
      throw new Error('GitHub 저장소 목록 응답 형식이 올바르지 않습니다');
    }
    if ((repos as unknown[]).some((r) => isRecord(r) && r.name === repoName)) {
      return;
    }

    // 이름만 보낸다. private를 주지 않아서 공개 저장소로 만들어진다(GitHub의 기본값, 옛 동작).
    const created = await this.send('POST', REPOS_URL, accessToken, {
      name: repoName,
    });
    if (!created.ok) {
      throw new GithubHttpError('GitHub 저장소 만들기', created.status);
    }
    await created.body?.cancel();

    await this.createOrUpdateFile(
      accessToken,
      owner,
      repoName,
      'README.md',
      'Initialize repository with README',
      readmeOf(repoName, kstWallClockNow().toISOString().slice(0, 10)),
    );
  }

  async createOrUpdateFile(
    accessToken: string,
    owner: string,
    repoName: string,
    path: string,
    commitMessage: string,
    content: string,
  ): Promise<string> {
    const url = contentsUrl(owner, repoName, path);
    // 이미 있는 파일을 덮어쓰려면 그 파일의 sha를 함께 보내야 한다. 404면 새 파일이다. 다른 오류는 던진다(옛 코드는 404만 무시했다).
    const found = await this.send('GET', url, accessToken);
    const sha = found.status === 404 ? undefined : await shaOf(found);

    const saved = await this.send('PUT', url, accessToken, {
      message: commitMessage,
      content: Buffer.from(content, 'utf8').toString('base64'),
      ...(sha === undefined ? {} : { sha }),
    });
    if (!saved.ok) throw new GithubHttpError('GitHub 파일 저장', saved.status);
    return commitShaOf(await saved.json());
  }

  async deleteFile(
    accessToken: string,
    owner: string,
    repoName: string,
    path: string,
    commitMessage: string,
  ): Promise<string> {
    const url = contentsUrl(owner, repoName, path);
    // 지울 파일의 sha를 먼저 읽는다. 파일이 없으면(404) 그대로 던진다. 글 삭제 쪽이 404만 따로 잡아 무시한다(옛 PostProcessingService).
    const sha = await shaOf(await this.send('GET', url, accessToken));

    const deleted = await this.send('DELETE', url, accessToken, {
      message: commitMessage,
      sha,
    });
    if (!deleted.ok) {
      throw new GithubHttpError('GitHub 파일 삭제', deleted.status);
    }
    return commitShaOf(await deleted.json());
  }

  // 프로필·이메일 조회가 같은 모양이다.
  private async get(
    url: string,
    accessToken: string,
    what: string,
  ): Promise<unknown> {
    const res = await this.send('GET', url, accessToken);
    if (!res.ok) throw new GithubHttpError(what, res.status);
    return res.json();
  }

  // 모든 요청이 같은 머리글과 제한 시간을 쓴다. Bearer는 "이 토큰을 가진 사람으로서 요청한다"는 인증 헤더다.
  // 본문(body)이 있으면 JSON으로 보낸다. 상태 코드는 보지 않는다: 어떤 상태가 오류인지는 부르는 쪽이 정한다.
  private send(
    method: string,
    url: string,
    accessToken: string,
    body?: unknown,
  ): Promise<Response> {
    return fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  }
}

// 파일 조회 응답에서 sha를 꺼낸다. 2xx가 아니면 던진다(404도 포함이다. 만들기 쪽은 404를 이 함수 앞에서 걸러낸다).
async function shaOf(res: Response): Promise<string> {
  if (!res.ok) throw new GithubHttpError('GitHub 파일 조회', res.status);
  const body: unknown = await res.json();
  if (!isRecord(body) || typeof body.sha !== 'string') {
    throw new Error('GitHub 파일 조회 응답 형식이 올바르지 않습니다');
  }
  return body.sha;
}

// 파일 저장·삭제 응답의 commit.sha다. 호출한 쪽이 커밋 기록에 남긴다.
function commitShaOf(body: unknown): string {
  if (
    !isRecord(body) ||
    !isRecord(body.commit) ||
    typeof body.commit.sha !== 'string'
  ) {
    throw new Error('GitHub 커밋 응답 형식이 올바르지 않습니다');
  }
  return body.commit.sha;
}
