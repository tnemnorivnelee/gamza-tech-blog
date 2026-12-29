import { ApiPropertyOptional } from '@nestjs/swagger';

// 승인 대기 사용자의 한 줄. 이름은 옛 OpenAPI 스키마 이름 그대로다. 값이 없는 칸은 키를 빼지 않고 null로 내보낸다.
export class PendingUserResponse {
  @ApiPropertyOptional({
    type: 'integer',
    format: 'int64',
    description: '유저 ID',
  })
  userId!: number;

  @ApiPropertyOptional({
    type: 'integer',
    format: 'int32',
    description: '감자기수',
  })
  gamjaBatch!: number | null;

  @ApiPropertyOptional({ type: 'string', description: '이름' })
  name!: string;

  @ApiPropertyOptional({ type: 'string', description: '포지션/직책' })
  position!: string | null;

  // format을 date-time으로 적지 않는다: 적으면 프론트 생성기가 Date로 바꾸는데, 시간대 표시가 없는 값이라 서버(UTC)와 브라우저(KST)가 다르게 읽는다.
  @ApiPropertyOptional({ type: 'string', description: '가입 요청 일시' })
  requestedAt!: string;
}
