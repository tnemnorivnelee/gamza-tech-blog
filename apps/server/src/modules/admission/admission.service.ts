import { Injectable } from '@nestjs/common';
import { BusinessException } from '../../common/error/business.exception.js';
import { ErrorCode } from '../../common/error/error-code.js';
import { javaTrim } from '../../common/spring-compat.js';
import type { LookupRequest } from './dto/lookup-request.dto.js';
import type { LookupResponse } from './dto/lookup-response.dto.js';
import { AdmissionRepository } from './admission.repository.js';

// 옛 AdmissionNormalizer.normalizeName이다: Java trim 뒤 소문자(Locale.ROOT). 등록할 때도 같은 규칙으로 저장했다.
export const normalizeName = (name: string) => javaTrim(name).toLowerCase();

@Injectable()
export class AdmissionService {
  constructor(private readonly admissions: AdmissionRepository) {}

  // 없으면 404 AD002다. 전화번호는 요청 검사에서 형식을 이미 확인해서 그대로 찾는다(옛 normalizePhone은 형식만 다시 봤다).
  async lookup({ name, phone }: LookupRequest): Promise<LookupResponse> {
    const status = await this.admissions.findStatus(normalizeName(name), phone);
    if (status === null)
      throw new BusinessException(ErrorCode.ADMISSION_RESULT_NOT_FOUND);
    return { status };
  }
}
