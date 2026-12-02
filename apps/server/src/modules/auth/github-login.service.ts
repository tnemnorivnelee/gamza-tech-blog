import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { GithubTokenStore } from '../github-token/github-token-store.js';
import { ProfileImageService } from '../profile-image/profile-image.service.js';
import { UserRepository } from '../user/user.repository.js';
import { GithubClient } from '../../infra/github/github-client.js';
import { JwtTokenService } from './jwt-token.service.js';
import { TokenStore } from './token-store.js';

const AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';

// 승인 화면에서 요구할 권한. 옛 설정값은 암호문이라 읽지 못했고, 코드에 남은 상수 GithubUser.GITHUB_OAUTH_SCOPES를 따른다
// (m3-github-login-plan.md D5).
const SCOPES = ['read:user', 'user:email', 'repo'];

// 오류에서 메시지만 꺼낸다. 로그에 객체 전체를 넣으면 요청 정보까지 딸려 나올 수 있어서 메시지만 쓴다.
const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

// 토큰 저장 실패를 로그에 적을 설명이다. DB 라이브러리(Prisma)의 오류는 메시지에 호출 인자(암호문)를 담을 수 있어서 이름과 코드만 쓴다.
// 우리 코드가 던진 일반 Error(예: 키가 설정되지 않음)는 값을 싣지 않으므로 메시지를 그대로 쓴다.
const describeSafely = (error: unknown) => {
  if (!(error instanceof Error)) return typeof error;
  if (error.constructor === Error) return error.message;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? `${error.name}(${code})` : error.name;
};

// 옛 Spring의 oauth2Login이 하던 일 중 우리 코드로 옮긴 부분과 OAuth2LoginSuccessHandler의 로그인 처리를 맡는다.
// HTTP(세션, 쿠키, 이동)는 컨트롤러가 하고, 여기는 "무엇을 할지"만 있다.
@Injectable()
export class GithubLoginService {
  // Nest의 로그 도구. 출력 앞에 클래스 이름이 붙는다.
  private readonly logger = new Logger(GithubLoginService.name);

  constructor(
    private readonly github: GithubClient,
    private readonly users: UserRepository,
    private readonly jwt: JwtTokenService,
    private readonly tokens: TokenStore,
    private readonly githubTokens: GithubTokenStore,
    private readonly profileImages: ProfileImageService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  // GitHub 승인 화면 주소. 매개변수 순서도 Spring이 만들던 주소와 같다.
  authorizationUrl(state: string): string {
    const clientId = this.config.get('GITHUB_CLIENT_ID', { infer: true });
    const redirectUri = this.config.get('GITHUB_REDIRECT_URI', {
      infer: true,
    });
    // 운영이 아니면 비워 둘 수 있다. 비어 있는 채로 부르면 잘못된 주소로 보내지 않고 여기서 막는다.
    if (!clientId || !redirectUri) {
      throw new Error('GitHub OAuth 환경변수(GITHUB_*)가 설정되지 않았습니다');
    }
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      scope: SCOPES.join(' '),
      state,
      redirect_uri: redirectUri,
    });
    return `${AUTHORIZE_URL}?${query.toString()}`;
  }

  // 승인 화면에서 돌아온 code로 로그인을 마친다(옛 OAuth2LoginSuccessHandler 순서 그대로):
  // 사용자 만들기 → 액세스·리프레시 토큰 발급 → 리프레시 토큰 교체. GitHub 호출이 실패하면 던진다.
  async login(
    code: string,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const githubToken = await this.github.exchangeCode(code);
    const profile = await this.github.fetchProfile(githubToken);
    const githubId = `g_${profile.id}`;

    // 처음 온 사용자만 PRE_REGISTER로 만든다. 이미 있으면 이름·이메일을 포함해 아무것도 바꾸지 않는다(옛 registerIfNewUser).
    const existing = await this.users.findByGithubId(githubId);
    if (!existing) {
      await this.users.create({
        githubId,
        role: 'PRE_REGISTER',
        name: profile.name ?? profile.login,
        nickname: profile.login,
        email: profile.email,
      });
    }

    const accessToken = this.jwt.createAccessToken(githubId);
    const refreshToken = this.jwt.createRefreshToken(githubId);
    await this.tokens.rotateRefreshToken(
      githubId,
      refreshToken,
      this.config.get('REFRESH_TOKEN_TTL_SECONDS', { infer: true }),
    );

    // GitHub 토큰은 로그인할 때마다(새 사용자도 기존 사용자도) 저장해서 덮어쓴다. 글 쓰기가 사용자의 저장소에 커밋할 때 쓴다(옛 GithubPostLoginHandler).
    // 응답은 이 일을 기다리지 않는다. 실패는 아래에서 삼킨다(옛 동작: 로그만 남는다).
    void this.saveGithubToken(githubId, githubToken);

    // 이메일을 비공개로 둔 사용자는 비어 있다. 로그인마다 비었는지 다시 보고(첫 로그인만이 아니다), 비었을 때만 GitHub를 부른다.
    // void: 끝나기를 기다리지 않는다. 옛 @Async 이벤트 처리기처럼 응답(302)은 이 일과 상관없이 나간다. 실패는 아래에서 삼킨다.
    const email = existing ? existing.email : profile.email;
    if (!email?.trim()) void this.fillEmail(githubId, githubToken);

    // 프로필 이미지가 없는 사용자는 GitHub 아바타를 저장소에 복사해 프로필 이미지로 잇는다(옛 GithubPostLoginHandler → enrichGithubDataIfMissing).
    // 필요한지는 서비스가 DB를 보고 정한다(옛 코드도 로그인마다 봤다). 옛 코드는 프로필을 한 번 더 불러 아바타 주소를 받았지만, 여기서는 이미 받은 프로필을 쓴다.
    // 위 둘과 마찬가지로 기다리지 않고 실패는 아래에서 삼킨다. 옛 코드는 이 일이 던지면 그 뒤의 토큰 저장을 건너뛰었지만 새 코드는 셋이 서로 상관없다.
    void this.attachAvatar(githubId, profile.avatarUrl);

    return { accessToken, refreshToken };
  }

  // 로그인은 이미 성공했으므로 어떤 실패도 던지지 않고 로그만 남긴다(improvement-candidates.md 16번).
  private async attachAvatar(
    githubId: string,
    avatarUrl: string | null,
  ): Promise<void> {
    try {
      await this.profileImages.attachGithubAvatarIfAbsent(githubId, avatarUrl);
    } catch (error) {
      this.logger.warn(
        `로그인 뒤 프로필 이미지 보강 실패 githubId=${githubId} cause=${describe(error)}`,
      );
    }
  }

  // 옛 GithubPostLoginHandler의 토큰 저장 부분. 로그인은 이미 성공했으므로 던지지 않고 로그만 남긴다(improvement-candidates.md 16번).
  // 토큰이 없으면 글 쓰기가 GITHUB_OAUTH_TOKEN_NOT_FOUND로 실패하고, 사용자가 다시 로그인하면 고쳐진다. 토큰은 로그에 싣지 않는다.
  private async saveGithubToken(
    githubId: string,
    githubToken: string,
  ): Promise<void> {
    try {
      await this.githubTokens.save(githubId, githubToken);
    } catch (error) {
      this.logger.warn(
        `로그인 뒤 GitHub 토큰 저장 실패 githubId=${githubId} cause=${describeSafely(error)}`,
      );
    }
  }

  // 옛 GithubPostLoginHandler의 이메일 부분. 로그인은 이미 성공했으므로 어떤 실패도 던지지 않고 로그만 남긴다(improvement-candidates.md 16번).
  private async fillEmail(
    githubId: string,
    githubToken: string,
  ): Promise<void> {
    let email: string;
    try {
      email = await this.github.fetchPrimaryEmail(githubToken);
    } catch (error) {
      // 인증된 주 이메일이 없거나 권한이 없는 사용자도 흔하다. 옛 코드도 debug 수준으로만 남기고 넘어갔다.
      this.logger.debug(
        `GitHub 주 이메일 조회를 건너뜀 githubId=${githubId} cause=${describe(error)}`,
      );
      return;
    }
    try {
      await this.users.updateEmailIfEmpty(githubId, email);
    } catch (error) {
      this.logger.warn(
        `로그인 뒤 이메일 저장 실패 githubId=${githubId} cause=${describe(error)}`,
      );
    }
  }

  // 로그인 뒤 프론트로 보낼 주소(옛 resolveRedirectUrl). location은 앞뒤 공백을 떼고 소문자로 바꿔서 허용 목록에 있으면 쓰고,
  // 없거나 목록 밖이면 기본값을 쓴다. 같은 이름이 여러 번 오면 첫 값을 본다(Spring의 getParameter와 같다).
  redirectUrl(location: unknown): string {
    const first: unknown = Array.isArray(location) ? location[0] : location;
    const requested =
      typeof first === 'string' ? first.trim().toLowerCase() : undefined;
    const allowed = this.config.get('OAUTH_ALLOWED_LOCATIONS', { infer: true });
    const chosen =
      requested !== undefined && allowed.includes(requested)
        ? requested
        : this.config.get('OAUTH_DEFAULT_LOCATION', { infer: true });
    return `https://${chosen}.${this.config.get('OAUTH_REDIRECT_DOMAIN_SUFFIX', { infer: true })}`;
  }
}
