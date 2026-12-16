import { ApiProperty } from '@nestjs/swagger';
import { FieldError } from '../../../common/dto/error-response.dto.js';
import { ValidationFailedException } from '../../../common/error/input.exception.js';
import { javaTrim } from '../../../common/spring-compat.js';

// 옛 AdmissionNormalizer.PHONE_REGEX다: 010·011·016·017·018·019로 시작하는 숫자 10~11자리(하이픈 없음).
export const PHONE_PATTERN = /^01[016789]\d{7,8}$/;

// 클래스 이름이 곧 스키마 이름이다(프론트 모델 이름과 같아야 한다).
export class LookupRequest {
  @ApiProperty({ type: 'string' })
  name: string;

  @ApiProperty({ type: 'string', pattern: PHONE_PATTERN.source })
  phone: string;
}

// 옛 Hibernate Validator의 기본 메시지(한국어)다. Pattern 메시지는 정규식을 그대로 넣는다 [추정: 기본 메시지 묶음의 형식, 옛 서버로 확인하지 못했다].
const NOT_BLANK_MESSAGE = '공백일 수 없습니다';
const PATTERN_MESSAGE = `"${PHONE_PATTERN.source}"와 일치해야 합니다`;

// 옛 @Valid @RequestBody LookupRequest와 같은 검사다: name은 @NotBlank, phone은 @NotBlank와 @Pattern.
// 위반하면 400 C001과 필드별 오류다. 오류 순서는 옛 Spring이 정하지 않아서 맞출 수 없다(칸 순서, NotBlank 먼저로 둔다).
// - 문자열이 아닌 값은 없는 값으로 본다(소개 쓰기의 검사와 같다).
// - 없는 값(null)은 @Pattern을 통과한다. 빈 문자열은 두 규칙을 다 어겨 오류가 둘이다.
export function validateLookupRequest(request: unknown): LookupRequest {
  const raw =
    typeof request === 'object' && request !== null
      ? (request as Record<string, unknown>)
      : {};
  const text = (value: unknown) => (typeof value === 'string' ? value : null);
  const name = text(raw.name);
  const phone = text(raw.phone);
  const errors: FieldError[] = [];
  if (name === null || javaTrim(name).length === 0)
    errors.push(FieldError.of('name', raw.name, NOT_BLANK_MESSAGE));
  if (phone === null || javaTrim(phone).length === 0)
    errors.push(FieldError.of('phone', raw.phone, NOT_BLANK_MESSAGE));
  if (phone !== null && !PHONE_PATTERN.test(phone))
    errors.push(FieldError.of('phone', phone, PATTERN_MESSAGE));
  if (errors.length > 0 || name === null || phone === null)
    throw new ValidationFailedException(errors);
  return { name, phone };
}
