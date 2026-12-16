import { Injectable } from '@nestjs/common';
import type { PageRequest } from '../../common/pageable.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';

// 프로젝트 목록의 한 줄에 필요한 값이다. Prisma의 타입(BigInt)은 이 파일 안에서 끝낸다.
export interface ProjectSummary {
  readonly id: number;
  readonly title: string;
  readonly description: string;
  readonly thumbnailUrl: string | null;
}

// 프로젝트 목록의 MySQL 구현이다(옛 ProjectQueryAdapter.findAllProjects). Prisma는 이런 *.repository.ts에서만 import한다.
@Injectable()
export class ProjectRepository {
  constructor(private readonly prisma: PrismaService) {}

  // 요청의 sort와 상관없이 항상 최신순이다(옛 쿼리가 createdAt 내림차순을 고정했다).
  // 옛 쿼리는 같은 값의 순서를 정하지 않았다. 쪽을 넘길 때 순서가 흔들리지 않도록 projectId 내림차순으로 마무리한다.
  // 옛 코드는 전체 개수도 셌지만 응답에 넣지 않았으므로 세지 않는다.
  async findProjectPage({
    page,
    size,
  }: PageRequest): Promise<ProjectSummary[]> {
    const rows = await this.prisma.project.findMany({
      orderBy: [{ createdAt: 'desc' }, { projectId: 'desc' }],
      skip: page * size,
      take: size,
      select: {
        projectId: true,
        title: true,
        description: true,
        thumbnailUrl: true,
      },
    });
    return rows.map((row) => ({
      id: Number(row.projectId),
      title: row.title,
      description: row.description,
      thumbnailUrl: row.thumbnailUrl,
    }));
  }
}
