import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import {
  decodeKey,
  decryptToken,
  encryptToken,
} from './github-token-cipher.js';
import { GithubTokenRepository } from './github-token.repository.js';
import { GithubTokenStore } from './github-token-store.js';

// 암호화해서 DB에 두는 운영 구현이다(D4: B안, docs/m6-write-api-plan.md). 키는 환경변수 GITHUB_TOKEN_ENCRYPTION_KEY다.
// 키가 없으면(개발에서 비워 둔 경우) 저장도 꺼내기도 일반 Error로 실패한다. 조용히 건너뛰지 않는다. 운영에서는 키가 필수라서 부팅 때 막힌다.
@Injectable()
export class EncryptedGithubTokenStore extends GithubTokenStore {
  private readonly logger = new Logger(EncryptedGithubTokenStore.name);

  constructor(
    private readonly repository: GithubTokenRepository,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {
    super();
  }

  private key(): Buffer {
    const encoded = this.config.get('GITHUB_TOKEN_ENCRYPTION_KEY', {
      infer: true,
    });
    if (!encoded) {
      throw new Error(
        'GitHub 토큰 암호화 키가 설정되지 않았습니다(GITHUB_TOKEN_ENCRYPTION_KEY)',
      );
    }
    return decodeKey(encoded);
  }

  async save(githubId: string, accessToken: string): Promise<void> {
    await this.repository.upsert(
      githubId,
      encryptToken(accessToken, githubId, this.key()),
    );
  }

  // 풀 수 없는 값(키를 잃었거나 바꿈, 값이 바뀜, 다른 사용자의 행)은 "없음"으로 본다. 사용자가 다시 로그인하면 새 값으로 덮어써져 고쳐진다.
  // 옛 서버에는 없던 경우다(평문이라 풀 일이 없었다). 오류 메시지·토큰·암호문은 로그에 싣지 않고 사용자만 남긴다.
  async find(githubId: string): Promise<string | null> {
    const key = this.key();
    const stored = await this.repository.findEncrypted(githubId);
    if (stored === null) return null;
    try {
      return decryptToken(stored, githubId, key);
    } catch {
      this.logger.warn(
        `저장된 GitHub 토큰을 풀 수 없어 없음으로 본다(키가 바뀌었거나 값이 바뀜) githubId=${githubId}`,
      );
      return null;
    }
  }
}
