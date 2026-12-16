import { Injectable } from '@nestjs/common';
import type { PageRequest } from '../../common/pageable.js';
import { ReadCache } from '../../common/read-cache.js';
import type { ProjectListResponse } from './dto/project-list-response.dto.js';
import { ProjectRepository } from './project.repository.js';

// 옛 ProjectUtil.makeSnippet(description, 100)이다. 길이는 Java의 length()처럼 UTF-16 단위로 센다(JS의 length·slice와 같다).
// 옛 ProjectMapper의 80자 요약은 쓰기 API의 응답에만 쓰였다.
const SNIPPET_LENGTH = 100;
export const toSnippet = (description: string) =>
  description.length <= SNIPPET_LENGTH
    ? description
    : `${description.slice(0, SNIPPET_LENGTH)}…`;

// 옛 @Cacheable(projectsListContent, unless = 빈 목록)을 여기에 건다. 옛 키는 쪽 번호·크기·정렬이었지만
// 정렬은 결과를 바꾸지 않으므로 키에서 뺐다. 쓰기 API가 없어서 지우는 곳도 없고 만료(5분)로만 바뀐다.
@Injectable()
export class ProjectService {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly cache: ReadCache,
  ) {}

  getAllProjects(page: PageRequest): Promise<ProjectListResponse[]> {
    return this.cache.cached(
      'projectsListContent',
      `${page.page}-${page.size}`,
      async () =>
        (await this.projects.findProjectPage(page)).map(
          ({ description, ...rest }) => ({
            ...rest,
            snippet: toSnippet(description),
          }),
        ),
      (list) => list.length === 0,
    );
  }
}
