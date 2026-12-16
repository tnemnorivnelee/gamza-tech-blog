import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, getSchemaPath } from '@nestjs/swagger';
import { Pageable } from '../../common/dto/pageable.dto.js';
import { ResponseDto } from '../../common/dto/response.dto.js';
import { parsePageable } from '../../common/pageable.js';
import { OkListOf } from '../../common/swagger/api-decorators.js';
import { Public } from '../auth/access.decorator.js';
import { ProjectListResponse } from './dto/project-list-response.dto.js';
import { ProjectService } from './project.service.js';

// 옛 @PageableDefault(size = 20)의 기본 크기다.
const DEFAULT_PAGE_SIZE = 20;

// @Controller: 이 클래스의 메서드들이 /api/v1/projects 아래 라우트가 된다.
// 쿼리는 @Query()로 통째로 받아 직접 해석한다(소개 목록과 같은 이유: 프론트 계약의 pageable과 맞춘다).
@Controller('api/v1/projects')
export class ProjectController {
  constructor(private readonly projects: ProjectService) {}

  // 쪽 단위로 읽지만 응답은 쪽 정보 없이 배열만이다(옛 컨트롤러가 page.getContent()만 돌려줬다).
  // 명세에는 pageable(객체 하나)로 적혀 있다(옛 springdoc, 글 검색과 같다). 실제로는 page, size, sort를 평평한 쿼리로 받는다.
  @ApiOperation({ summary: '전체 프로젝트 목록 조회' })
  @Public()
  @Get()
  @ApiQuery({
    name: 'pageable',
    required: true,
    schema: { $ref: getSchemaPath(Pageable) },
  })
  @OkListOf(ProjectListResponse)
  async getAllProjects(@Query() query: Record<string, unknown>) {
    return ResponseDto.of(
      '프로젝트 목록 조회 성공',
      await this.projects.getAllProjects(
        parsePageable(query, DEFAULT_PAGE_SIZE),
      ),
    );
  }
}
