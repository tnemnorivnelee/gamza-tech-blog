// 재발급이 한 번에 내주는 토큰 한 쌍.
export interface IssuedTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
}

// 재발급 한 번에 필요한 값.
export interface RotateRequest {
  readonly githubId: string;
  readonly sid: string; // 로그인 번호
  readonly usedJti: string; // 브라우저가 낸 리프레시 토큰의 번호
  readonly nextJti: string; // 새 리프레시 토큰의 번호
  readonly tokens: IssuedTokens; // 교체가 받아들여지면 내줄 토큰
}

// 'missing': 로그인이 없다(로그아웃했거나 마감이 지났다). 'reused': 이미 쓴 토큰이 유예 시간 뒤에 다시 왔다.
export type RotateResult = IssuedTokens | 'missing' | 'reused';

// 같은 리프레시 토큰에 같은 결과를 돌려주는 시간(초). 동시 요청과 응답 유실을 봐준다.
// 길수록 훔친 옛 토큰도 오래 통하므로 짧게 둔다(backend-plan.md 6절).
export const ROTATE_GRACE_SECONDS = 10;

// 로그인 상태를 적어 두는 공유 메모장의 계약. 운영 구현은 RedisTokenStore이고, 시험에서 끼우는 가짜가 InMemoryTokenStore다.
// interface는 실행할 때 사라져서 Nest가 "무엇을 넣어 줄지" 알 수 없다. 남아 있는 추상 클래스를 이름표로 쓴다.
// 일반 API 요청은 이 저장소를 보지 않는다. 로그인, 재발급, 로그아웃, 탈퇴만 쓴다. 키 이름은 괄호에 적었다.
export abstract class TokenStore {
  // 로그인을 시작한다. 기기마다 따로라서 다른 기기의 로그인은 그대로다. (login:<githubId>:<sid> → 지금 유효한 리프레시 토큰 번호)
  abstract startLogin(
    githubId: string,
    sid: string,
    refreshJti: string,
    ttlSeconds: number,
  ): Promise<void>;
  // 리프레시 토큰을 새 것으로 바꾼다. 마감(login 키의 만료)은 늘리지 않는다.
  // 유예 시간 안에 같은 토큰이 또 오면 처음 결과를 그대로 준다(멱등). (rotated:<옛 번호> → 그때 내준 토큰)
  // 유예 시간이 지난 옛 토큰이면 도난으로 보고 그 로그인을 끝낸다.
  abstract rotate(request: RotateRequest): Promise<RotateResult>;
  // 로그인을 끝낸다. 없는 로그인이면 아무 일도 없다.
  abstract endLogin(githubId: string, sid: string): Promise<void>;
  // 그 사용자의 로그인을 모든 기기에서 끝낸다(탈퇴).
  abstract endAllLogins(githubId: string): Promise<void>;
}
