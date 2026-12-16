import { ApiPropertyOptional } from '@nestjs/swagger';

// 프로젝트 목록의 한 줄. 이름은 옛 OpenAPI 스키마 이름 그대로다.
// 값이 없는 썸네일 주소는 키를 빼지 않고 null로 내보낸다(옛 record는 NON_NULL이 아니다).
export class ProjectListResponse {
  @ApiPropertyOptional({ type: 'integer', format: 'int64' })
  id!: number;

  @ApiPropertyOptional({ type: 'string' })
  title!: string;

  @ApiPropertyOptional({ type: 'string' })
  snippet!: string;

  @ApiPropertyOptional({ type: 'string' })
  thumbnailUrl!: string | null;
}
