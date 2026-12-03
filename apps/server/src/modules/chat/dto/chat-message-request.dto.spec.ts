import { ValidationFailedException } from '../../../common/error/input.exception.js';
import {
  type ChatMessageRequest,
  validateChatMessageRequest,
} from './chat-message-request.dto.js';

const NOT_BLANK = '메시지는 비어 있을 수 없습니다.';
const SIZE = '메시지는 2000자를 초과할 수 없습니다.';

// 던진 검증 오류의 (필드, 값, 메시지) 목록을 꺼낸다. 통과하면 undefined다.
function errorsOf(request: unknown) {
  try {
    validateChatMessageRequest(request as ChatMessageRequest | undefined);
  } catch (error) {
    if (error instanceof ValidationFailedException)
      return error.fieldErrors.map(({ field, value, reason }) => ({
        field,
        value,
        reason,
      }));
    throw error;
  }
  return undefined;
}

describe('validateChatMessageRequest (옛 @NotBlank + @Size(max = 2000))', () => {
  it.each([
    ['한 글자', 'a'],
    ['2000자', '가'.repeat(2000)],
    ['앞뒤 공백이 있어도 통과한다', ' 안녕 '],
    ['앞뒤 공백까지 합쳐 2000자', ` ${'가'.repeat(1998)} `],
  ])('통과한다: %s', (_label, message) => {
    expect(errorsOf({ message })).toBeUndefined();
  });

  // 없는 값은 @NotBlank만 위반한다(@Size는 null을 통과시킨다). 거부된 값은 빈 문자열로 나간다.
  it.each([
    ['message가 없다', {}],
    ['message가 null이다', { message: null }],
    ['본문이 아예 없다', undefined],
  ])('%s: 필수 오류 하나', (_label, request) => {
    expect(errorsOf(request)).toEqual([
      { field: 'message', value: '', reason: NOT_BLANK },
    ]);
  });

  // @NotBlank는 Java의 trim(U+0020 이하)으로 본다. 빈 문자열과 공백뿐인 글은 길이가 2000 이하라 @Size는 통과한다.
  it.each(['', '   ', '\t\n', '\u0000'])(
    '공백뿐이면(%j) 필수 오류 하나다',
    (message) => {
      expect(errorsOf({ message })).toEqual([
        { field: 'message', value: message, reason: NOT_BLANK },
      ]);
    },
  );

  // trim이 지우지 않는 공백(전각 공백, 줄바꿈 없는 공백 등)뿐인 글은 이 검사를 통과한다. 서비스의 isBlank 검사가 막는다(500).
  it.each(['　', ' ', ' '])(
    '공백이어도 Java trim이 지우지 않는 글자뿐이면(%j) 통과한다',
    (message) => {
      expect(errorsOf({ message })).toBeUndefined();
    },
  );

  it('2001자는 길이 오류 하나이고 거부된 값은 글 그대로다', () => {
    const message = '가'.repeat(2001);
    expect(errorsOf({ message })).toEqual([
      { field: 'message', value: message, reason: SIZE },
    ]);
  });

  // UTF-16 코드 단위로 센다(Java String.length). 이모지는 두 칸이라 1001개면 2002다.
  it('이모지는 두 칸으로 센다', () => {
    expect(errorsOf({ message: '😀'.repeat(1000) })).toBeUndefined();
    expect(errorsOf({ message: '😀'.repeat(1001) })).toEqual([
      { field: 'message', value: '😀'.repeat(1001), reason: SIZE },
    ]);
  });

  // 공백뿐인데 2000자를 넘으면 둘 다 위반한다. 순서는 옛 Spring이 정하지 않아서 시험으로 고정하지 않는다.
  it('공백뿐인 2001자는 필수와 길이를 둘 다 위반한다', () => {
    const message = ' '.repeat(2001);
    const errors = errorsOf({ message });
    expect(errors).toHaveLength(2);
    expect(errors).toEqual(
      expect.arrayContaining([
        { field: 'message', value: message, reason: NOT_BLANK },
        { field: 'message', value: message, reason: SIZE },
      ]),
    );
  });

  it('문자열이 아니면 필수 오류다', () => {
    expect(errorsOf({ message: 123 })).toEqual([
      { field: 'message', value: '123', reason: NOT_BLANK }, // 거부된 값은 문자열로 바뀌어 실린다
    ]);
  });
});
