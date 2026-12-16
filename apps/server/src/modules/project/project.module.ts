import { Module } from '@nestjs/common';
import { ReadCacheModule } from '../../common/read-cache.module.js';
import { PrismaModule } from '../../infra/prisma/prisma.module.js';
import { ProjectController } from './project.controller.js';
import { ProjectRepository } from './project.repository.js';
import { ProjectService } from './project.service.js';

// 프로젝트 목록 조회 기능 하나를 묶는 모듈이다.
@Module({
  imports: [PrismaModule, ReadCacheModule],
  controllers: [ProjectController],
  providers: [ProjectService, ProjectRepository],
})
export class ProjectModule {}
