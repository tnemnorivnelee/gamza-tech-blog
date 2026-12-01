import {
  commitMessageOrDefault,
  postFileName,
  postPath,
  primaryTag,
} from './post-github.js';

describe('primaryTag (옛 PostUtil.primaryTag)', () => {
  it.each([
    [null, 'etc'],
    [undefined, 'etc'],
    [[], 'etc'],
    [[null], 'etc'],
    [['   '], 'etc'],
    [['Spring', 'Java'], 'Spring'],
  ])('%j → %s', (tags, expected) => {
    expect(primaryTag(tags)).toBe(expected);
  });

  // 옛 코드는 첫 태그만 봤다. 첫 태그가 비어 있으면 두 번째가 있어도 etc다.
  it('첫 태그가 비었으면 두 번째 태그로 넘어가지 않고 etc다', () => {
    expect(primaryTag(['', 'Spring'])).toBe('etc');
  });

  // Java의 isBlank는 줄바꿈하지 않는 공백(U+00A0)을 공백으로 보지 않는다.
  it('줄바꿈하지 않는 공백만 있는 태그는 비지 않은 태그다', () => {
    expect(primaryTag(['\u00a0'])).toBe('\u00a0');
  });
});

describe('postPath (옛 PostUtil.buildPostPath)', () => {
  it('PotatoStudy/<첫 태그>/<글번호>-<제목>.md이고 허용되지 않는 글자가 이어진 곳은 _ 하나다', () => {
    expect(postPath(12n, '스프링 시작하기!', ['Spring', 'Java'])).toBe(
      'PotatoStudy/Spring/12-스프링_시작하기_.md',
    );
  });

  it.each([
    ['a-b.c', '1-a_b_c.md'],
    ['Hi 😀 there', '1-Hi_there.md'],
    ['ㅋㅋ 정리', '1-ㅋㅋ_정리.md'],
    ['snake_case_1', '1-snake_case_1.md'],
  ])('제목 %j → 파일 이름 %s', (title, fileName) => {
    expect(postPath(1n, title, ['t'])).toBe(`PotatoStudy/t/${fileName}`);
  });

  it('태그 폴더 이름도 같은 규칙으로 바꾼다', () => {
    expect(postPath(3n, 't', ['C++ 언어'])).toBe('PotatoStudy/C_언어/3-t.md');
  });

  it('태그가 없으면 etc 폴더다', () => {
    expect(postPath(3n, 't', [])).toBe('PotatoStudy/etc/3-t.md');
  });

  it.each([null, '', '   '])('제목이 비면(%j) untitled다', (title) => {
    expect(postPath(3n, title, ['t'])).toBe('PotatoStudy/t/3-untitled.md');
  });

  it('줄바꿈하지 않는 공백만 있는 태그는 비지 않았으므로 _ 폴더가 된다', () => {
    expect(postPath(3n, 't', ['\u00a0'])).toBe('PotatoStudy/_/3-t.md');
  });
});

describe('postFileName', () => {
  it('"<글번호>-<바꾼 제목>.md"다', () => {
    expect(postFileName(5n, '제목 하나')).toBe('5-제목_하나.md');
    expect(postFileName(5n, ' ')).toBe('5-untitled.md');
  });
});

describe('commitMessageOrDefault (옛 PostUtil.messageOrDefault)', () => {
  it('요청의 메시지가 있으면 그대로 쓴다', () => {
    expect(commitMessageOrDefault('첫 글', 'Add', ['Spring'], '제목')).toBe(
      '첫 글',
    );
  });

  // 기본 메시지의 태그와 제목은 경로와 달리 원래 글자 그대로다.
  it.each([null, undefined, '', '  \n'])(
    '메시지가 비면(%j) "<동작>: [<첫 태그>] <제목>"이다',
    (explicit) => {
      expect(
        commitMessageOrDefault(explicit, 'Add', ['C++ 언어'], '제목 원문!'),
      ).toBe('Add: [C++ 언어] 제목 원문!');
    },
  );

  it('태그가 없으면 기본 메시지의 태그는 etc다', () => {
    expect(commitMessageOrDefault(null, 'Update', [], 't')).toBe(
      'Update: [etc] t',
    );
  });

  // Swagger UI가 채우는 "string"을 빈 값으로 보는 것은 옛 deleteFromGitHub뿐이다. 작성·수정의 메시지는 그대로 쓴다.
  it('"string"은 빈 값이 아니다(작성·수정)', () => {
    expect(commitMessageOrDefault('string', 'Add', ['t'], 'x')).toBe('string');
  });
});
