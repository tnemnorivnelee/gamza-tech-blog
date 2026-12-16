import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import type { AdmissionStatus } from './dto/lookup-response.dto.js';

// 합격 결과 조회의 MySQL 구현이다(옛 findByNameNormalizedAndPhoneDigits). Prisma는 이런 *.repository.ts에서만 import한다.
@Injectable()
export class AdmissionRepository {
  constructor(private readonly prisma: PrismaService) {}

  // (정규화한 이름, 전화번호)는 DB의 유일 제약(uq_admission_name_phone)이라 많아야 한 줄이다. 없으면 null.
  async findStatus(
    nameNormalized: string,
    phoneDigits: string,
  ): Promise<AdmissionStatus | null> {
    const row = await this.prisma.admissionResult.findUnique({
      where: { nameNormalized_phoneDigits: { nameNormalized, phoneDigits } },
      select: { status: true },
    });
    return row?.status ?? null;
  }
}
