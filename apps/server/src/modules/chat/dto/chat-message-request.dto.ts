import { ApiProperty } from '@nestjs/swagger';
import { FieldError } from '../../../common/dto/error-response.dto.js';
import { ValidationFailedException } from '../../../common/error/input.exception.js';
import { javaTrim } from '../../../common/spring-compat.js';

// 클래스 이름이 곧 스키마 이름이다(프론트 모델 이름과 같아야 한다).
export class ChatMessageRequest {
  @ApiProperty({ type: 'string', maxLength: 2000 })
  message: string;
}

// 서비스도 같은 길이를 방어 검사로 다시 본다(옛 GamzaChatService).
export const MAX_MESSAGE_LENGTH = 2000;

const NOT_BLANK_MESSAGE = '메시지는 비어 있을 수 없습니다.';
const SIZE_MESSAGE = '메시지는 2000자를 초과할 수 없습니다.';

// 옛 @Valid @RequestBody ChatMessageRequest와 같은 검사다: @NotBlank(없거나 공백뿐이면 거부)와 @Size(max = 2000).
// 위반하면 400 C001과 필드별 오류(field, 거부된 값, 규칙의 메시지)다.
// - @NotBlank는 Java의 trim(U+0020 이하를 지움)으로 비었는지 본다. 그래서 javaTrim이다.
//   trim이 지우지 않는 공백(전각 공백 등)뿐인 글은 여기를 통과하고 서비스의 isBlank 검사에서 500이 된다(옛 동작 그대로).
// - @Size는 문자열의 length(UTF-16 코드 단위 수)다. JS의 .length와 같아서 이모지는 두 칸이다. 앞뒤 공백도 센다.
// - 없는 값(null)은 @Size를 통과한다. 그래서 내용이 없으면 오류는 하나뿐이고, 공백뿐인 2001자는 둘 다 위반해 오류가 둘이다.
//   두 오류의 순서는 옛 Spring이 정하지 않아서 맞출 수 없다(위반 집합의 순회 순서). 여기서는 @NotBlank를 먼저 둔다.
export function validateChatMessageRequest(
  request: ChatMessageRequest | undefined,
): void {
  const message: unknown = request?.message;
  const text = typeof message === 'string' ? message : null;
  const errors: FieldError[] = [];
  if (text === null || javaTrim(text).length === 0)
    errors.push(FieldError.of('message', message, NOT_BLANK_MESSAGE));
  if (text !== null && text.length > MAX_MESSAGE_LENGTH)
    errors.push(FieldError.of('message', text, SIZE_MESSAGE));
  if (errors.length > 0) throw new ValidationFailedException(errors);
}
