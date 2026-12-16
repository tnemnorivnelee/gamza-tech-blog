import { ApiPropertyOptional } from '@nestjs/swagger';

// 옛 AdmissionStatus enum이다. 선언 순서가 OpenAPI의 enum 순서가 된다.
export const ADMISSION_STATUSES = ['PASS', 'FAIL'] as const;
export type AdmissionStatus = (typeof ADMISSION_STATUSES)[number];

// 필드에 enum을 직접 적어야 프론트 생성기가 LookupResponseStatusEnum 타입을 만든다.
export class LookupResponse {
  @ApiPropertyOptional({ type: 'string', enum: ADMISSION_STATUSES })
  status!: AdmissionStatus;
}
