// 사용자 role. 로그인과 재발급이 DB에서 읽어 액세스 토큰에 담고, 가드는 토큰의 값만 본다.
export type UserRole = 'ADMIN' | 'USER' | 'PRE_REGISTER' | 'PENDING';

// shortcut: 로그인·재발급이 쓰는 githubId·role과 로그인이 쓰는 email만 둔다. 학번·기수·포지션 등 나머지 컬럼은 읽고 쓰는 API(M5~M6)가 필요해질 때 늘린다.
// email은 GitHub에서 비공개로 둔 사용자가 비어 있다(로그인 뒤 보강이 채운다).
export interface User {
  readonly githubId: string;
  readonly role: UserRole;
  readonly email: string | null;
}

// 로그인이 처음 온 사용자를 만들 때 쓰는 값(옛 UserMapper.toEntity). 학번·기수·포지션은 가입 화면(프로필 쓰기 API, M6)에서 채우므로 아직 없다.
// shortcut: 로그인·재발급이 읽지 않는 필드(name, nickname)라서 User와 따로 둔다. 읽는 API(M5)가 두 필드를 쓰게 되면 하나로 합친다.
export interface NewUser extends User {
  readonly name: string;
  readonly nickname: string;
}

// 사용자 저장소의 계약. 구현을 바꿔 끼울 곳(운영은 Prisma, 시험은 인메모리)이라 타입으로 분리했다.
// interface는 실행할 때 사라져서 Nest가 "무엇을 넣어 줄지" 알 수 없다. 남아 있는 추상 클래스를 이름표로 쓴다.
// 필요해지는 대로 메서드를 더한다: 로그인과 재발급이 findByGithubId를, GitHub 로그인(M3)이 create와 updateEmailIfEmpty를 쓴다.
export abstract class UserRepository {
  abstract findByGithubId(githubId: string): Promise<User | undefined>;
  abstract create(user: NewUser): Promise<void>;
  // 이메일이 비어 있을 때만 채운다(옛 UserServiceImpl.updateEmailIfEmpty). 이미 있으면 아무것도 바꾸지 않는다.
  abstract updateEmailIfEmpty(githubId: string, email: string): Promise<void>;
}
