import { BusinessException } from '../../common/error/business.exception.js';
import { ErrorCode } from '../../common/error/error-code.js';
import type { AdmissionRepository } from './admission.repository.js';
import { AdmissionService, normalizeName } from './admission.service.js';

function setup(status: 'PASS' | 'FAIL' | null) {
  const repo = { findStatus: vi.fn().mockResolvedValue(status) };
  return {
    repo,
    service: new AdmissionService(repo as unknown as AdmissionRepository),
  };
}

describe('normalizeName (옛 AdmissionNormalizer.normalizeName)', () => {
  it('앞뒤 공백을 지우고 소문자로 바꾼다', () => {
    expect(normalizeName('  Kim Gamja\t')).toBe('kim gamja');
    expect(normalizeName('감자')).toBe('감자');
  });
});

describe('AdmissionService.lookup', () => {
  it('정규화한 이름과 번호로 찾아 상태를 준다', async () => {
    const { service, repo } = setup('PASS');
    await expect(
      service.lookup({ name: ' Gamja ', phone: '01012345678' }),
    ).resolves.toEqual({ status: 'PASS' });
    expect(repo.findStatus).toHaveBeenCalledWith('gamja', '01012345678');
  });

  it('없으면 404 AD002다', async () => {
    const { service } = setup(null);
    const error: unknown = await service
      .lookup({ name: '감자', phone: '01012345678' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BusinessException);
    expect((error as BusinessException).errorCode).toBe(
      ErrorCode.ADMISSION_RESULT_NOT_FOUND,
    );
  });
});
