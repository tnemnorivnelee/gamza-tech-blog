// GitHub가 알려 주는 프로필 중 로그인에 쓰는 것만 담는다(옛 GithubUser가 읽던 id, login, name, email, avatar_url).
// 비공개로 둔 이름·이메일·이미지는 GitHub가 null로 준다.
export interface GithubProfile {
  readonly id: number;
  readonly login: string;
  readonly name: string | null;
  readonly email: string | null;
  readonly avatarUrl: string | null;
}

// GitHub가 2xx가 아닌 상태로 답했을 때 던진다. 호출하는 쪽이 상태 코드로 갈라 다룬다(예: 파일 삭제의 404는 무시한다).
// 메시지에는 무엇을 하다 실패했는지와 상태 코드만 싣는다. 토큰이나 파일 내용은 싣지 않는다.
export class GithubHttpError extends Error {
  constructor(
    what: string,
    readonly status: number,
  ) {
    super(`${what} 실패: HTTP ${status}`);
    this.name = 'GithubHttpError';
  }
}

// GitHub 서버에 보내는 요청의 계약(옛 GithubApiClient). 앞의 세 개는 로그인이, 뒤의 네 개는 글 쓰기(M6-5c)가 쓴다.
// 운영 구현은 FetchGithubClient이고, 시험은 가짜를 끼워 GitHub를 실제로 부르지 않는다.
// 로그인에서 던지는 오류는 그대로 로그인 실패로 다룬다(실패하면 시작 경로로 되돌린다).
// interface는 실행할 때 사라져서 Nest가 "무엇을 넣어 줄지" 알 수 없다. 남아 있는 추상 클래스를 이름표로 쓴다.
export abstract class GithubClient {
  // 승인 화면에서 돌아온 code를 GitHub 액세스 토큰으로 바꾼다.
  abstract exchangeCode(code: string): Promise<string>;
  // 토큰 주인의 프로필을 가져온다.
  abstract fetchProfile(accessToken: string): Promise<GithubProfile>;
  // "주 이메일이면서 인증된 것"을 가져온다. 없으면 던진다(user:email 권한이 필요하다).
  abstract fetchPrimaryEmail(accessToken: string): Promise<string>;

  // 토큰이 아직 살아 있는지 본다. 2xx면 true, 401이면 false(GitHub에서 취소됐다). 그 밖의 오류(403, 5xx, 연결 실패)는 던진다.
  abstract isTokenValid(accessToken: string): Promise<boolean>;
  // 사용자 저장소 repoName이 없으면 만들고 README.md를 커밋한다. 있는지는 목록의 첫 페이지(30개)만 보고 정한다(옛 동작, 개선 후보 46번).
  abstract createRepositoryIfNotExists(
    accessToken: string,
    owner: string,
    repoName: string,
  ): Promise<void>;
  // 파일을 만들거나 고친다(이미 있으면 그 파일의 sha를 붙여 덮어쓴다). 만든 커밋의 sha를 돌려준다.
  abstract createOrUpdateFile(
    accessToken: string,
    owner: string,
    repoName: string,
    path: string,
    commitMessage: string,
    content: string,
  ): Promise<string>;
  // 파일을 지운다. 없으면 상태 404인 GithubHttpError를 던진다. 지운 커밋의 sha를 돌려준다.
  abstract deleteFile(
    accessToken: string,
    owner: string,
    repoName: string,
    path: string,
    commitMessage: string,
  ): Promise<string>;
}
