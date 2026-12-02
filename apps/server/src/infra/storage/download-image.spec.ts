import { ErrorCode } from '../../common/error/error-code.js';
import { downloadImage } from './download-image.js';

// 전역 fetch를 가짜로 바꿔서 실제 서버를 부르지 않는다. 응답은 한 번 읽으면 비므로 시험마다 새로 만든다.
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

const respond = (body: string, status = 200) =>
  fetchMock.mockResolvedValueOnce(new Response(body, { status }));

// 옛 uploadFromUrl의 모든 실패는 PROFILE_IMAGE_UPLOAD_FAILED(U011)였다.
const uploadFailed = {
  errorCode: ErrorCode.PROFILE_IMAGE_UPLOAD_FAILED,
};

describe('downloadImage', () => {
  it('내려받은 내용을 주고, 파일 이름은 주소 경로의 마지막 조각이다(쿼리는 이름이 아니다)', async () => {
    respond('abc');

    const file = await downloadImage(
      'https://avatars.githubusercontent.com/u/1001?v=4',
    );

    expect(file).toEqual({
      originalName: '1001',
      size: 3,
      buffer: Buffer.from('abc'),
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://avatars.githubusercontent.com/u/1001?v=4',
    );
  });

  // 옛 코드는 URI.create(...).getPath()라서 퍼센트 인코딩이 풀린 경로를 썼다.
  it('경로의 퍼센트 인코딩은 풀어서 이름으로 쓴다', async () => {
    respond('abc');

    const file = await downloadImage('https://img.test/a/%EA%B0%90.png');

    expect(file.originalName).toBe('감.png');
  });

  it('이름이 비면(경로가 /로 끝남) image_<시각>이다', async () => {
    respond('abc');
    respond('abc');

    const dir = await downloadImage('https://img.test/dir/', () => 1234);
    const root = await downloadImage('https://img.test', () => 5678);

    expect(dir.originalName).toBe('image_1234');
    expect(root.originalName).toBe('image_5678');
  });

  // 옛 name.isBlank(): 공백뿐인 이름도 비었다고 본다.
  it('이름이 공백뿐이어도 image_<시각>이다', async () => {
    respond('abc');

    const file = await downloadImage('https://img.test/dir/%20%20', () => 99);

    expect(file.originalName).toBe('image_99');
  });

  it('프로토콜의 대소문자는 가리지 않는다(HTTPS)', async () => {
    respond('abc');

    await expect(
      downloadImage('HTTPS://img.test/a.png'),
    ).resolves.toMatchObject({ originalName: 'a.png' });
  });

  // 응답의 url은 따라간 끝의 주소다. 옛 Java 연결은 프로토콜이 바뀌는 이동(https → http)을 따라가지 않았다고 기억한다 [추정].
  // fetch는 따라가므로, 끝 주소가 HTTPS가 아니면 막는다.
  const redirectedTo = (url: string, body = 'abc') => {
    const response = new Response(body);
    Object.defineProperty(response, 'url', { value: url });
    fetchMock.mockResolvedValueOnce(response);
  };

  it('HTTPS에서 HTTP로 이동하면 U011이다', async () => {
    redirectedTo('http://img.test/a.png');

    await expect(downloadImage('https://img.test/a.png')).rejects.toMatchObject(
      uploadFailed,
    );
  });

  it('HTTPS끼리 이동하면 내려받는다', async () => {
    redirectedTo('https://cdn.img.test/a.png');

    await expect(
      downloadImage('https://img.test/a.png'),
    ).resolves.toMatchObject({ size: 3 });
  });

  it('HTTPS가 아니면 U011이고 내려받지 않는다', async () => {
    await expect(downloadImage('http://img.test/a.png')).rejects.toMatchObject(
      uploadFailed,
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['', '   ', 'not a url'])(
    '비었거나 주소로 읽을 수 없으면(%j) U011이고 내려받지 않는다',
    async (url) => {
      await expect(downloadImage(url)).rejects.toMatchObject(uploadFailed);

      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  // 옛 url.openStream()은 4xx·5xx를 IOException으로 던졌고 그것을 U011로 바꿨다.
  it.each([404, 500])('응답 상태가 %i이면 U011이다', async (status) => {
    respond('nope', status);

    await expect(downloadImage('https://img.test/a.png')).rejects.toMatchObject(
      uploadFailed,
    );
  });

  it('연결이 실패해도 U011이다', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));

    await expect(downloadImage('https://img.test/a.png')).rejects.toMatchObject(
      uploadFailed,
    );
  });
});
