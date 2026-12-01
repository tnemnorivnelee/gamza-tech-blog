import { Injectable } from '@nestjs/common';
import { GithubTokenStore } from './github-token-store.js';

// 시험용 메모리 저장소다. 운영에서는 쓰지 않는다(시험이 overrideProvider로 끼운다). 암호화는 하지 않는다: 시험이 저장된 값을 바로 본다.
@Injectable()
export class InMemoryGithubTokenStore extends GithubTokenStore {
  readonly tokens = new Map<string, string>();

  save(githubId: string, accessToken: string): Promise<void> {
    this.tokens.set(githubId, accessToken);
    return Promise.resolve();
  }

  find(githubId: string): Promise<string | null> {
    return Promise.resolve(this.tokens.get(githubId) ?? null);
  }
}
