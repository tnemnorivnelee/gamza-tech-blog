import { randomBytes } from 'node:crypto';
import {
  decodeKey,
  decryptToken,
  encryptToken,
} from './github-token-cipher.js';

// 시험용 값은 파일에 적지 않고 계산한다(비밀값 스캐너가 오탐하지 않게).
const key = Buffer.alloc(32, 'k');
const otherKey = Buffer.alloc(32, 'o');
const TOKEN = Buffer.alloc(20, 't').toString('hex');
const GITHUB_ID = 'g_1001';

describe('encryptToken / decryptToken', () => {
  it('암호화한 값을 같은 키와 githubId로 풀면 원래 토큰이 나온다', () => {
    const stored = encryptToken(TOKEN, GITHUB_ID, key);

    expect(decryptToken(stored, GITHUB_ID, key)).toBe(TOKEN);
  });

  it('저장된 값에 평문 토큰이 들어 있지 않다', () => {
    const stored = encryptToken(TOKEN, GITHUB_ID, key);

    expect(stored).not.toContain(TOKEN);
    // Base64로 풀어도 평문이 그대로 보이지 않는다.
    expect(Buffer.from(stored, 'base64').toString('latin1')).not.toContain(
      TOKEN,
    );
  });

  it('같은 토큰을 두 번 암호화해도 값이 다르다(매번 새 IV)', () => {
    const first = encryptToken(TOKEN, GITHUB_ID, key);
    const second = encryptToken(TOKEN, GITHUB_ID, key);

    expect(first).not.toBe(second);
    expect(decryptToken(first, GITHUB_ID, key)).toBe(TOKEN);
    expect(decryptToken(second, GITHUB_ID, key)).toBe(TOKEN);
  });

  it('저장 형식은 Base64(IV 12 + 태그 16 + 암호문)이고 암호문 길이는 토큰과 같다', () => {
    const raw = Buffer.from(encryptToken(TOKEN, GITHUB_ID, key), 'base64');

    expect(raw.length).toBe(12 + 16 + Buffer.byteLength(TOKEN));
  });

  it('긴 토큰과 한글이 든 값도 왕복한다', () => {
    const long = 'x'.repeat(2000);
    expect(
      decryptToken(encryptToken(long, GITHUB_ID, key), GITHUB_ID, key),
    ).toBe(long);
    expect(
      decryptToken(encryptToken('토큰', GITHUB_ID, key), GITHUB_ID, key),
    ).toBe('토큰');
  });

  // 저장 형식의 어느 구간(IV, 태그, 암호문)을 바꿔도 풀리지 않아야 한다.
  it.each([
    ['IV', 0],
    ['인증 태그', 12],
    ['암호문', 28],
  ])('%s의 한 바이트만 바뀌어도 던진다', (_name, offset) => {
    const raw = Buffer.from(encryptToken(TOKEN, GITHUB_ID, key), 'base64');
    raw[offset] ^= 0x01;

    expect(() =>
      decryptToken(raw.toString('base64'), GITHUB_ID, key),
    ).toThrow();
  });

  it('다른 키로는 풀 수 없다', () => {
    const stored = encryptToken(TOKEN, GITHUB_ID, key);

    expect(() => decryptToken(stored, GITHUB_ID, otherKey)).toThrow();
  });

  it('다른 githubId로는 풀 수 없다(다른 사용자의 행으로 복사해도 풀리지 않는다)', () => {
    const stored = encryptToken(TOKEN, GITHUB_ID, key);

    expect(() => decryptToken(stored, 'g_1002', key)).toThrow();
  });

  it.each(['', 'AAAA', randomBytes(27).toString('base64')])(
    '너무 짧은 값은 던진다 (%s)',
    (stored) => {
      expect(() => decryptToken(stored, GITHUB_ID, key)).toThrow(
        '암호문이 너무 짧습니다',
      );
    },
  );

  it('태그가 잘려 있으면 던진다', () => {
    const raw = Buffer.from(encryptToken(TOKEN, GITHUB_ID, key), 'base64');
    // 태그 16바이트 중 앞 8바이트만 남기고 이어 붙인다.
    const truncated = Buffer.concat([
      raw.subarray(0, 12),
      raw.subarray(12, 20),
      raw.subarray(28),
    ]);

    expect(() =>
      decryptToken(truncated.toString('base64'), GITHUB_ID, key),
    ).toThrow();
  });

  it('오류 메시지에 토큰이나 키가 들어 있지 않다', () => {
    const stored = encryptToken(TOKEN, GITHUB_ID, key);
    let message = '';
    try {
      decryptToken(stored, GITHUB_ID, otherKey);
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).not.toBe('');
    expect(message).not.toContain(TOKEN);
    expect(message).not.toContain(stored);
  });
});

describe('decodeKey', () => {
  it('Base64로 풀어서 정확히 32바이트면 그 바이트를 준다', () => {
    expect(decodeKey(key.toString('base64')).equals(key)).toBe(true);
  });

  // 긴 키를 잘라 쓰거나 해시로 줄이지 않는다. 길이가 맞지 않으면 던진다.
  it.each([0, 16, 31, 33, 64])('%d바이트 키는 던진다', (bytes) => {
    expect(() =>
      decodeKey(Buffer.alloc(bytes, 'k').toString('base64')),
    ).toThrow('32바이트');
  });
});
