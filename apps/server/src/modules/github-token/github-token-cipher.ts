import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

// GitHub 액세스 토큰을 DB에 저장하기 위한 암호화다(AES-256-GCM, node:crypto).
// 옛 서버는 평문으로 저장했고 이것은 AGENTS.md가 금지한다. 저장 형태만 바꾸고 동작(사용자당 하나, 로그인마다 덮어씀)은 같다.
//
// 저장 형식은 Base64(IV 12바이트 + 인증 태그 16바이트 + 암호문)이다.
// - IV(초기화 값): 저장할 때마다 새로 뽑는다. 같은 토큰도 매번 다른 값이 된다. GCM은 같은 키로 IV를 재사용하면 안 된다.
// - 인증 태그: 값이 한 바이트라도 바뀌었는지 확인한다. 바뀌었으면 풀 때 던진다(변조 감지).
// - AAD(추가 인증 데이터): githubId를 묶는다. 암호문 자체에는 들어 있지 않지만 풀 때 같은 값이어야 한다.
//   다른 사용자의 행으로 암호문을 복사해도 풀리지 않는다.
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

// 환경변수의 Base64 키를 바이트로 바꾼다. 정확히 32바이트여야 한다(AES-256). 긴 키를 해시로 줄여서 맞추지 않는다.
export function decodeKey(base64Key: string): Buffer {
  const key = Buffer.from(base64Key, 'base64');
  if (key.length !== KEY_BYTES) {
    throw new Error(`암호화 키는 ${KEY_BYTES}바이트여야 합니다`);
  }
  return key;
}

export function encryptToken(
  accessToken: string,
  githubId: string,
  key: Buffer,
): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(Buffer.from(githubId, 'utf8'));
  const ciphertext = Buffer.concat([
    cipher.update(accessToken, 'utf8'),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString(
    'base64',
  );
}

// 키가 틀렸거나, 값이 바뀌었거나, 다른 githubId의 암호문이면 던진다. 오류 메시지에 값은 들어 있지 않다.
export function decryptToken(
  stored: string,
  githubId: string,
  key: Buffer,
): string {
  const raw = Buffer.from(stored, 'base64');
  if (raw.length < IV_BYTES + TAG_BYTES) {
    throw new Error('암호문이 너무 짧습니다');
  }
  // authTagLength를 밝혀야 짧게 잘린 태그를 받아들이지 않는다.
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    raw.subarray(0, IV_BYTES),
    { authTagLength: TAG_BYTES },
  );
  decipher.setAAD(Buffer.from(githubId, 'utf8'));
  decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([
    decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)),
    decipher.final(),
  ]).toString('utf8');
}
