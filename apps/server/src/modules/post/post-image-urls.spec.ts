import { extractImageUrls } from './post-image-urls.js';

const DOMAIN = 'example-bucket.s3.ap-northeast-2.amazonaws.com';
const ownsUrl = (url: string) => url.includes(DOMAIN);
const bucket = (key: string) => `https://${DOMAIN}/${key}`;

describe('extractImageUrls (옛 PostImageServiceUtil.extractImageUrls)', () => {
  it('이 저장소의 이미지 주소를 나온 순서대로, 중복도 그대로 고른다', () => {
    const content = [
      `![a](${bucket('tmp_images/1_a.png')})`,
      '본문',
      `![b](${bucket('post-images/3/2_b.png')}) ![a again](${bucket('tmp_images/1_a.png')})`,
    ].join('\n');

    expect(extractImageUrls(content, ownsUrl)).toEqual([
      bucket('tmp_images/1_a.png'),
      bucket('post-images/3/2_b.png'),
      bucket('tmp_images/1_a.png'),
    ]);
  });

  it('남의 주소, 상대 경로, http(s)가 아닌 주소는 고르지 않는다', () => {
    const content = [
      '![x](https://avatars.githubusercontent.com/u/1)',
      '![x](/images/a.png)',
      `![x](ftp://${DOMAIN}/a.png)`,
      `![x](HTTPS://${DOMAIN}/a.png)`,
    ].join('\n');

    expect(extractImageUrls(content, ownsUrl)).toEqual([]);
  });

  // 본문에 직접 넣은 이미지(data URL)는 저장소와 상관없이 고른다(옛 코드 그대로).
  it('data:image/로 시작하는 주소는 고르고 다른 data: 주소는 고르지 않는다', () => {
    const content =
      '![a](data:image/png;base64,AAAA) ![b](data:text/plain;base64,AAAA)';

    expect(extractImageUrls(content, ownsUrl)).toEqual([
      'data:image/png;base64,AAAA',
    ]);
  });

  it('주소 앞뒤 공백은 지운다', () => {
    expect(extractImageUrls(`![a](  ${bucket('a.png')}\t)`, ownsUrl)).toEqual([
      bucket('a.png'),
    ]);
  });

  it('느낌표 없는 링크는 이미지가 아니다', () => {
    expect(extractImageUrls(`[a](${bucket('a.png')})`, ownsUrl)).toEqual([]);
  });

  it('설명에 줄바꿈이 있어도 이미지다', () => {
    expect(extractImageUrls(`![a\nb](${bucket('a.png')})`, ownsUrl)).toEqual([
      bucket('a.png'),
    ]);
  });

  it('주소는 첫 닫는 괄호에서 끝난다', () => {
    expect(extractImageUrls(`![a](${bucket('a(1).png')})`, ownsUrl)).toEqual([
      bucket('a(1'),
    ]);
  });

  it('저장소가 아무 주소도 인정하지 않으면(설정되지 않은 저장소) data 이미지만 남는다', () => {
    expect(
      extractImageUrls(
        `![a](${bucket('a.png')}) ![b](data:image/gif;base64,R0)`,
        () => false,
      ),
    ).toEqual(['data:image/gif;base64,R0']);
  });
});
