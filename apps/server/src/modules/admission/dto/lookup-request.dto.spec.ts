import { ValidationFailedException } from '../../../common/error/input.exception.js';
import { validateLookupRequest } from './lookup-request.dto.js';

// 위반한 칸과 메시지만 뽑는다.
function violations(body: unknown): [string, string][] {
  try {
    validateLookupRequest(body);
    return [];
  } catch (error) {
    if (!(error instanceof ValidationFailedException)) throw error;
    return error.fieldErrors.map((e) => [e.field, e.reason]);
  }
}

const PATTERN = '"^01[016789]\\d{7,8}$"와 일치해야 합니다';
const BLANK = '공백일 수 없습니다';

describe('validateLookupRequest (옛 @Valid LookupRequest)', () => {
  it('맞는 요청은 값을 그대로 돌려준다', () => {
    expect(
      validateLookupRequest({ name: ' 감자 ', phone: '01012345678' }),
    ).toEqual({ name: ' 감자 ', phone: '01012345678' });
  });

  it.each(['0101234567', '01912345678'])('형식에 맞는 번호: %s', (phone) => {
    expect(violations({ name: '감자', phone })).toEqual([]);
  });

  it.each(['010-1234-5678', '01212345678', '010123456', '010123456789'])(
    '형식에 안 맞는 번호는 Pattern 오류: %s',
    (phone) => {
      expect(violations({ name: '감자', phone })).toEqual([['phone', PATTERN]]);
    },
  );

  it('칸이 없으면 NotBlank만, 빈 문자열이면 phone은 둘 다 어긴다', () => {
    expect(violations({})).toEqual([
      ['name', BLANK],
      ['phone', BLANK],
    ]);
    expect(violations({ name: '  ', phone: '' })).toEqual([
      ['name', BLANK],
      ['phone', BLANK],
      ['phone', PATTERN],
    ]);
  });

  it('본문이 없어도 400 검사 오류다', () => {
    expect(violations(undefined)).toHaveLength(2);
  });
});
