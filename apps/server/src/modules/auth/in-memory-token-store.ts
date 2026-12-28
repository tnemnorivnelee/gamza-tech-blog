import { Injectable } from '@nestjs/common';
import {
  type IssuedTokens,
  ROTATE_GRACE_SECONDS,
  type RotateRequest,
  type RotateResult,
  TokenStore,
} from './token-store.js';

// 키마다 만료 시각을 두는 맵. Redis 키의 만료(EX)처럼 지난 항목은 읽을 때 치운다.
class TtlMap<V> {
  private readonly entries = new Map<string, { value: V; expiresAt: number }>();

  set(key: string, value: V, ttlSeconds: number): void {
    this.entries.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  }

  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  // Redis의 SET … KEEPTTL처럼 값만 바꾸고 만료는 그대로 둔다. 없는 키는 만들지 않는다.
  replace(key: string, value: V): void {
    const entry = this.entries.get(key);
    if (entry !== undefined) entry.value = value;
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  deleteByPrefix(prefix: string): void {
    for (const key of this.entries.keys())
      if (key.startsWith(prefix)) this.entries.delete(key);
  }
}

// 시험에서 Redis 대신 끼우는 가짜 저장소다(프론트 시험의 MSW 같은 역할). 운영 기본 구현은 RedisTokenStore다.
// 메모리에만 저장하고 재시작하면 사라진다.
// @Injectable은 "Nest가 이 클래스를 만들고 주입할 수 있다"는 표시다.
@Injectable()
export class InMemoryTokenStore extends TokenStore {
  private readonly logins = new TtlMap<string>(); // <githubId>:<sid>
  private readonly rotated = new TtlMap<IssuedTokens>(); // rotated:<옛 번호>

  startLogin(
    githubId: string,
    sid: string,
    refreshJti: string,
    ttlSeconds: number,
  ): Promise<void> {
    this.logins.set(`${githubId}:${sid}`, refreshJti, ttlSeconds);
    return Promise.resolve();
  }

  rotate(request: RotateRequest): Promise<RotateResult> {
    return Promise.resolve(this.decide(request));
  }

  endLogin(githubId: string, sid: string): Promise<void> {
    this.logins.delete(`${githubId}:${sid}`);
    return Promise.resolve();
  }

  endAllLogins(githubId: string): Promise<void> {
    this.logins.deleteByPrefix(`${githubId}:`);
    return Promise.resolve();
  }

  // RedisTokenStore의 Lua 스크립트와 같은 판단이다.
  private decide(request: RotateRequest): RotateResult {
    const { usedJti, nextJti, tokens } = request;
    const login = `${request.githubId}:${request.sid}`;
    const current = this.logins.get(login);
    if (current === undefined) return 'missing';
    if (current === usedJti) {
      this.logins.replace(login, nextJti);
      this.rotated.set(usedJti, tokens, ROTATE_GRACE_SECONDS);
      return tokens;
    }
    const saved = this.rotated.get(usedJti);
    if (saved !== undefined) return saved;
    this.logins.delete(login);
    return 'reused';
  }
}
