import { ApiPropertyOptional } from '@nestjs/swagger';

// 글 작성·수정의 응답. 이름은 옛 OpenAPI 스키마 이름 그대로다.
export class PostResponse {
  @ApiPropertyOptional({ type: 'integer', format: 'int64' })
  postId!: number;

  // 작성자의 githubId(g_<숫자>)다.
  @ApiPropertyOptional({ type: 'string' })
  authorGithubId!: string;

  @ApiPropertyOptional({ type: 'string' })
  repositoryName!: string;

  @ApiPropertyOptional({ type: 'string' })
  title!: string;

  // 저장한 본문 그대로다. 작성 직후에는 임시 이미지 주소가 남아 있다(이미지는 응답 뒤에 옮긴다).
  @ApiPropertyOptional({ type: 'string' })
  content!: string;

  @ApiPropertyOptional({ type: 'array', items: { type: 'string' } })
  tags!: string[];

  @ApiPropertyOptional({ type: 'string' })
  commitMessage!: string | null;

  @ApiPropertyOptional({ type: 'string', format: 'date-time' })
  createdAt!: string;

  @ApiPropertyOptional({ type: 'string', format: 'date-time' })
  updatedAt!: string;
}
