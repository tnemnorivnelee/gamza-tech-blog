import { X509Certificate, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// 운영 DB(RDS)의 서버 인증서를 확인하는 데 쓰는 인증기관 묶음이다. 비밀이 아니라 AWS가 공개하는 파일이지만,
// 150KB의 글자 덩어리라 PR에서 눈으로 바뀐 곳을 찾기 어렵다. 내용이 바뀌거나 깨지면 여기서 드러나게 해시를 고정한다.
// 받은 곳과 바꾸는 방법은 apps/server/certs/README.md. 파일을 바꿀 때는 이 이름과 해시, 개수도 함께 바꾼다.
const FILE = new URL(
  '../../../certs/rds-global-bundle-2026-12-10.pem',
  import.meta.url,
);
const SHA256 =
  '90a6f1a7978a1b1b096dca6c57511ca48d3b8cf052f8e704baf358f34ea2f21b';

describe('RDS 인증기관 묶음', () => {
  const pem = readFileSync(FILE, 'utf8');

  it('기록한 해시와 같다', () => {
    expect(createHash('sha256').update(pem).digest('hex')).toBe(SHA256);
  });

  it('인증서만 들어 있고 개인 키는 없다', () => {
    expect(pem).not.toContain('PRIVATE KEY');
    const blocks =
      pem.match(
        /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g,
      ) ?? [];
    expect(blocks).toHaveLength(114);
    // 내려받다 끊기거나 깨진 인증서가 없는지 하나씩 읽어 본다(만료일은 보지 않는다, 시간이 지나면 깨지는 시험이 된다).
    for (const block of blocks) {
      expect(() => new X509Certificate(block)).not.toThrow();
    }
  });
});
