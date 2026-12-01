import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { EncryptedGithubTokenStore } from './encrypted-github-token-store.js';
import { encryptToken } from './github-token-cipher.js';
import type { GithubTokenRepository } from './github-token.repository.js';

// 시험용 값은 파일에 적지 않고 계산한다.
const key = Buffer.alloc(32, 'k');
const KEY = key.toString('base64');
const OTHER_KEY = Buffer.alloc(32, 'o').toString('base64');
const TOKEN = Buffer.alloc(20, 't').toString('hex');

// DB 대신 Map을 쓰는 가짜 저장소다. 저장된 문자열이 곧 DB에 들어가는 값이다.
class FakeRepository {
  readonly rows = new Map<string, string>();

  upsert(githubId: string, encrypted: string): Promise<void> {
    this.rows.set(githubId, encrypted);
    return Promise.resolve();
  }

  findEncrypted(githubId: string): Promise<string | null> {
    return Promise.resolve(this.rows.get(githubId) ?? null);
  }
}

// configuredKey가 null이면 키가 설정되지 않은 상태다(undefined는 기본값을 쓰게 되어서 못 쓴다).
function setup(configuredKey: string | null = KEY) {
  const repository = new FakeRepository();
  const store = new EncryptedGithubTokenStore(
    repository as unknown as GithubTokenRepository,
    new ConfigService<EnvironmentVariables, true>({
      GITHUB_TOKEN_ENCRYPTION_KEY: configuredKey ?? undefined,
    }),
  );
  return { repository, store };
}

describe('EncryptedGithubTokenStore', () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('save와 find', () => {
    it('저장한 토큰을 같은 사용자로 꺼내면 원래 값이 나온다', async () => {
      const { store } = setup();

      await store.save('g_1', TOKEN);

      expect(await store.find('g_1')).toBe(TOKEN);
    });

    it('DB에 들어가는 값은 암호문이고 평문 토큰이 아니다', async () => {
      const { store, repository } = setup();

      await store.save('g_1', TOKEN);

      const stored = repository.rows.get('g_1') ?? '';
      expect(stored).not.toBe('');
      expect(stored).not.toContain(TOKEN);
    });

    it('이미 있으면 덮어쓴다', async () => {
      const { store } = setup();
      const second = Buffer.alloc(20, 'n').toString('hex');

      await store.save('g_1', TOKEN);
      await store.save('g_1', second);

      expect(await store.find('g_1')).toBe(second);
    });

    it('사용자마다 따로 둔다', async () => {
      const { store } = setup();
      const other = Buffer.alloc(20, 'n').toString('hex');

      await store.save('g_1', TOKEN);
      await store.save('g_2', other);

      expect(await store.find('g_1')).toBe(TOKEN);
      expect(await store.find('g_2')).toBe(other);
    });

    it('저장된 것이 없으면 null이고 경고도 남기지 않는다', async () => {
      const { store } = setup();

      expect(await store.find('g_1')).toBeNull();
      expect(warn).not.toHaveBeenCalled();
    });
  });

  // 풀 수 없는 값은 "없음"으로 본다. 사용자가 다시 로그인하면 덮어써서 고쳐진다(옛 서버에는 없던 경우).
  describe('풀 수 없는 값', () => {
    it('키가 바뀌었으면 null이고 경고를 남긴다', async () => {
      const { store, repository } = setup(OTHER_KEY);
      repository.rows.set('g_1', encryptToken(TOKEN, 'g_1', key));

      expect(await store.find('g_1')).toBeNull();
      expect(warn).toHaveBeenCalledOnce();
    });

    it('값이 바뀌었으면 null이다', async () => {
      const { store, repository } = setup();
      await store.save('g_1', TOKEN);
      const raw = Buffer.from(repository.rows.get('g_1') ?? '', 'base64');
      raw[raw.length - 1] ^= 0x01;
      repository.rows.set('g_1', raw.toString('base64'));

      expect(await store.find('g_1')).toBeNull();
      expect(warn).toHaveBeenCalledOnce();
    });

    it('다른 사용자의 행으로 복사한 암호문은 풀리지 않아 null이다', async () => {
      const { store, repository } = setup();
      await store.save('g_1', TOKEN);
      repository.rows.set('g_2', repository.rows.get('g_1') ?? '');

      expect(await store.find('g_2')).toBeNull();
      expect(await store.find('g_1')).toBe(TOKEN);
    });

    it('평문이 들어 있는 행(복원한 옛 평문 값 같은 것)도 암호문으로 읽지 않고 null이다', async () => {
      const { store, repository } = setup();
      repository.rows.set('g_1', TOKEN);

      expect(await store.find('g_1')).toBeNull();
    });

    it('경고에는 사용자만 싣고 토큰·암호문·키는 싣지 않는다', async () => {
      const { store, repository } = setup(OTHER_KEY);
      const stored = encryptToken(TOKEN, 'g_1', key);
      repository.rows.set('g_1', stored);

      await store.find('g_1');

      const message = String(warn.mock.calls[0][0]);
      expect(message).toContain('g_1');
      for (const secret of [TOKEN, stored, KEY, OTHER_KEY]) {
        expect(message).not.toContain(secret);
      }
    });

    it('다시 저장하면 새 값으로 고쳐진다', async () => {
      const { store, repository } = setup();
      repository.rows.set('g_1', 'garbage');
      expect(await store.find('g_1')).toBeNull();

      await store.save('g_1', TOKEN);

      expect(await store.find('g_1')).toBe(TOKEN);
    });
  });

  describe('키가 설정되지 않았거나 길이가 틀렸을 때', () => {
    // 조용히 건너뛰지 않는다. "없음"으로 바꾸면 설정 실수가 가려진다.
    it('키가 없으면 저장도 꺼내기도 일반 Error로 실패하고 저장소는 건드리지 않는다', async () => {
      const { store, repository } = setup(null);
      const upsert = vi.spyOn(repository, 'upsert');
      const find = vi.spyOn(repository, 'findEncrypted');

      await expect(store.save('g_1', TOKEN)).rejects.toThrow(
        'GITHUB_TOKEN_ENCRYPTION_KEY',
      );
      await expect(store.find('g_1')).rejects.toThrow(
        'GITHUB_TOKEN_ENCRYPTION_KEY',
      );
      expect(upsert).not.toHaveBeenCalled();
      expect(find).not.toHaveBeenCalled();
    });

    it('키 길이가 32바이트가 아니면 던진다(환경변수 검증이 먼저 막지만 여기서도 확인한다)', async () => {
      const { store, repository } = setup(
        Buffer.alloc(16, 'k').toString('base64'),
      );

      await expect(store.save('g_1', TOKEN)).rejects.toThrow('32바이트');
      expect(repository.rows.size).toBe(0);
    });
  });
});
