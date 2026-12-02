import { BusinessException } from '../../common/error/business.exception.js';
import {
  ErrorCode,
  type ErrorCodeInfo,
} from '../../common/error/error-code.js';
import {
  validateProfileImageFile,
  validateProfileImageUrl,
} from './profile-image.validator.js';

const MB3 = 3 * 1024 * 1024;
const file = (originalName: string, size = 10) => ({
  originalName,
  size,
  buffer: Buffer.alloc(0),
});

function codeOf(name: string, size?: number): ErrorCodeInfo | undefined {
  try {
    validateProfileImageFile(file(name, size));
  } catch (error) {
    if (error instanceof BusinessException) return error.errorCode;
    throw error;
  }
  return undefined;
}

// 옛 ProfileImageValidator.validateFile: 비어 있음(U008) → 3MB 초과(U009) → 확장자(U010) 순서다.
describe('validateProfileImageFile', () => {
  it.each([
    'a.jpg',
    'a.jpeg',
    'a.png',
    'a.gif',
    'A.PNG',
    'a.JpG',
    'x.tar.png',
    '.png', // 점이 있으면 마지막 점 뒤가 확장자다(숨김 파일 이름도 그렇다)
    '사진 1.jpeg',
  ])('통과: %s', (name) => {
    expect(codeOf(name)).toBeUndefined();
  });

  it.each(['a.webp', 'a.svg', 'a.png.exe', 'a.txt', 'noextension', 'a.', ''])(
    '확장자가 네 가지가 아니면 U010이다: %j',
    (name) => {
      expect(codeOf(name)).toBe(ErrorCode.PROFILE_IMAGE_INVALID_TYPE);
    },
  );

  it('크기는 3MB까지 통과하고 1바이트만 넘어도 U009다', () => {
    expect(codeOf('a.png', MB3)).toBeUndefined();
    expect(codeOf('a.png', MB3 + 1)).toBe(
      ErrorCode.PROFILE_IMAGE_SIZE_EXCEEDED,
    );
  });

  it('비어 있으면 U008이다', () => {
    expect(codeOf('a.png', 0)).toBe(ErrorCode.PROFILE_IMAGE_EMPTY);
  });

  it('검사 순서: 비어 있음이 크기와 확장자보다 먼저, 크기가 확장자보다 먼저다', () => {
    expect(codeOf('a.txt', 0)).toBe(ErrorCode.PROFILE_IMAGE_EMPTY);
    expect(codeOf('a.txt', MB3 + 1)).toBe(
      ErrorCode.PROFILE_IMAGE_SIZE_EXCEEDED,
    );
  });
});

// 옛 ProfileImageValidator.validateUrl이다. 로그인 뒤 GitHub 아바타 주소를 올리기 전에 거른다.
describe('validateProfileImageUrl', () => {
  const urlCode = (url: string): ErrorCodeInfo | undefined => {
    try {
      validateProfileImageUrl(url);
    } catch (error) {
      if (error instanceof BusinessException) return error.errorCode;
      throw error;
    }
    return undefined;
  };

  it.each([
    'https://avatars.githubusercontent.com/u/1001?v=4',
    'https://raw.githubusercontent.com/a/b/c',
    'https://github.com/a',
    'https://GITHUB.com/a',
  ])(
    '호스트가 github.com·githubusercontent.com으로 끝나면 확장자와 상관없이 통과한다 (%s)',
    (url) => {
      expect(urlCode(url)).toBeUndefined();
    },
  );

  // 옛 코드는 host.endsWith("github.com")이라 evilgithub.com도 통과한다(개선 후보 58번). 시험으로 지금 모양을 고정한다.
  it('endsWith로 보므로 evilgithub.com도 통과한다', () => {
    expect(urlCode('https://evilgithub.com/a')).toBeUndefined();
  });

  it.each(['a.png', 'a.JPG', 'a.jpeg', 'a.gif', 'a.png?x=1'])(
    '다른 호스트는 경로의 확장자가 jpg·jpeg·png·gif여야 한다 (%s)',
    (path) => {
      expect(urlCode(`https://img.test/dir/${path}`)).toBeUndefined();
    },
  );

  it.each([
    'https://img.test/dir/a',
    'https://img.test/dir/a.webp',
    // 점이 없으면 이름 전체가 확장자인 것으로 읽으면 안 된다.
    'https://img.test/dir/png',
    'https://img.test/dir/',
    'https://img.test',
  ])('다른 호스트에서 확장자가 없거나 다른 것이면 U010이다 (%s)', (url) => {
    expect(urlCode(url)).toBe(ErrorCode.PROFILE_IMAGE_INVALID_TYPE);
  });

  it.each(['', '   '])('비어 있으면(%j) U008이다', (url) => {
    expect(urlCode(url)).toBe(ErrorCode.PROFILE_IMAGE_EMPTY);
  });

  it('주소로 읽을 수 없으면 U010이다', () => {
    expect(urlCode('not a url')).toBe(ErrorCode.PROFILE_IMAGE_INVALID_TYPE);
  });
});
