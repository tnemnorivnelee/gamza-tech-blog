import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

// 글 작성·수정 요청. 클래스 이름이 곧 스키마 이름이다(프론트 모델 이름과 같아야 한다).
// 옛 컨트롤러에 @Valid가 없어서 @NotBlank·@NotEmpty는 실제로 검사되지 않았다. 여기서도 검사하지 않고 명세에만 필수로 적는다.
export class PostRequest {
  @ApiProperty({ type: 'string' })
  title!: string;

  @ApiProperty({ type: 'string' })
  content!: string;

  @ApiProperty({ type: 'array', items: { type: 'string' } })
  tags!: string[];

  // GitHub 커밋 메시지다. 비우면 "Add: [<첫 태그>] <제목>"으로 커밋한다.
  @ApiPropertyOptional({ type: 'string' })
  commitMessage?: string;
}
