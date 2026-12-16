import { Module } from '@nestjs/common';
import { PrismaModule } from '../../infra/prisma/prisma.module.js';
import { AdmissionController } from './admission.controller.js';
import { AdmissionRepository } from './admission.repository.js';
import { AdmissionService } from './admission.service.js';

// 합격 결과 조회 기능을 묶는 모듈이다. 옛 조회에는 캐시가 없어서 ReadCacheModule은 필요 없다.
@Module({
  imports: [PrismaModule],
  controllers: [AdmissionController],
  providers: [AdmissionService, AdmissionRepository],
})
export class AdmissionModule {}
