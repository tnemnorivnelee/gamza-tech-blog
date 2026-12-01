// 사용자의 GitHub 액세스 토큰을 맡아 두는 곳의 계약이다(옛 GithubOAuthTokenDao). 운영 구현은 EncryptedGithubTokenStore(암호화해서 DB에)이고,
// 시험에서 끼우는 가짜가 InMemoryGithubTokenStore다. interface는 실행할 때 사라져서 Nest가 "무엇을 넣어 줄지" 알 수 없다. 남아 있는 추상 클래스를 이름표로 쓴다.
// 토큰은 글 쓰기(M6-5)가 사용자의 GitHub 저장소에 커밋할 때 쓴다. 동작은 옛 서버와 같다: 사용자당 하나, 로그인마다 덮어씀, 만료 없음.
export abstract class GithubTokenStore {
  // 토큰을 저장한다. 이미 있으면 덮어쓴다. 사용자(githubId)가 없으면 던진다.
  abstract save(githubId: string, accessToken: string): Promise<void>;
  // 토큰을 꺼낸다. 저장된 것이 없거나 풀 수 없으면 null이다.
  abstract find(githubId: string): Promise<string | null>;
}
