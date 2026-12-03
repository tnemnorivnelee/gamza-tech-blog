import { ConfigService } from '@nestjs/config';
import { FetchGeminiClient } from './fetch-gemini-client.js';

// 전역 fetch를 가짜로 바꿔서 진짜 Gemini를 부르지 않는다. 응답은 한 번 읽으면 비므로 시험마다 새로 만든다.
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

// 시험용 가짜 키다. 비밀값이 아니다.
const KEY = 'test-gemini-key';

function create(env: Record<string, unknown> = {}) {
  return new FetchGeminiClient(
    new ConfigService({
      GEMINI_API_KEY: KEY,
      GEMINI_MODEL: 'gemini-3.5-flash-lite',
      ...env,
    }),
  );
}

const respondJson = (body: unknown, status = 200) =>
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify(body), { status }),
  );

const reply = (text: unknown) => ({
  candidates: [{ content: { parts: [{ text }], role: 'model' } }],
});

describe('FetchGeminiClient.generateTextWithSystem', () => {
  describe('요청 모양 (옛 GeminiApiClient + GeminiRequest)', () => {
    it('모델 주소로 POST하고, 키는 쿼리, 본문은 system_instruction과 contents다', async () => {
      respondJson(reply('안녕하세요'));

      await create().generateTextWithSystem('시스템 지시', '사용자 글');

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${KEY}`,
      );
      expect(init?.method).toBe('POST');
      expect(init?.headers).toEqual({
        'content-type': 'application/json',
        accept: 'application/json',
      });
      expect(JSON.parse(init?.body as string)).toEqual({
        system_instruction: { parts: [{ text: '시스템 지시' }] },
        contents: [{ parts: [{ text: '사용자 글' }] }],
      });
    });

    it('모델 이름은 설정에서 읽는다', async () => {
      respondJson(reply('답'));

      await create({
        GEMINI_MODEL: 'gemini-test-model',
      }).generateTextWithSystem('s', 'u');

      expect(fetchMock.mock.calls[0][0]).toContain(
        '/models/gemini-test-model:generateContent',
      );
    });

    // 옛 연결 5초, 읽기 15초 제한을 요청 전체 15초 하나로 옮겼다(fetch는 둘을 나눌 수 없다).
    it('시간 제한 신호를 붙여 보낸다', async () => {
      respondJson(reply('답'));

      await create().generateTextWithSystem('s', 'u');

      expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    });
  });

  describe('응답 읽기', () => {
    it('첫 후보의 첫 조각의 글을 Java trim으로 다듬어 돌려준다', async () => {
      respondJson({
        candidates: [
          {
            content: {
              parts: [{ text: ' \n안녕하세요\n ' }, { text: '둘째' }],
            },
          },
          { content: { parts: [{ text: '둘째 후보' }] } },
        ],
        usageMetadata: { totalTokenCount: 3 },
      });

      await expect(create().generateTextWithSystem('s', 'u')).resolves.toBe(
        '안녕하세요',
      );
    });

    // Java trim은 전각 공백을 지우지 않는다.
    it('전각 공백은 지우지 않는다', async () => {
      respondJson(reply('　답　'));

      await expect(create().generateTextWithSystem('s', 'u')).resolves.toBe(
        '　답　',
      );
    });
  });

  // 옛 코드는 모두 IllegalStateException이라 전역 필터가 500 C004로 바꾼다. 여기서는 일반 Error다.
  describe('실패', () => {
    it('HTTP 오류는 상태와 응답 내용을 담아 던진다', async () => {
      respondJson({ error: { message: 'quota exceeded' } }, 429);

      const failed = create().generateTextWithSystem('s', 'u');

      await expect(failed).rejects.toThrow(/Gemini API 호출 실패: HTTP 429/);
      await expect(failed).rejects.toThrow(/quota exceeded/);
    });

    it('오류 메시지에 키가 들어가지 않는다', async () => {
      // undici는 연결 실패를 "fetch failed"로 던지고 원인을 cause에 둔다.
      fetchMock.mockRejectedValueOnce(
        new TypeError('fetch failed', {
          cause: new Error(`connect ECONNREFUSED ?key=${KEY}`),
        }),
      );

      const error = await create()
        .generateTextWithSystem('s', 'u')
        .then(
          () => {
            throw new Error('던져야 한다');
          },
          (e: unknown) => e as Error,
        );

      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/Gemini API 호출 실패/);
      expect(String(error.stack)).not.toContain(KEY);
      expect(String(error.cause)).not.toContain(KEY);
    });

    it('시간이 지나 중단되어도 같은 오류다', async () => {
      fetchMock.mockRejectedValueOnce(
        new DOMException(
          'The operation was aborted due to timeout',
          'TimeoutError',
        ),
      );

      await expect(create().generateTextWithSystem('s', 'u')).rejects.toThrow(
        /Gemini API 호출 실패/,
      );
    });

    it('2xx인데 JSON이 아니면 던진다', async () => {
      fetchMock.mockResolvedValueOnce(new Response('<html>', { status: 200 }));

      await expect(create().generateTextWithSystem('s', 'u')).rejects.toThrow(
        /Gemini API 호출 실패/,
      );
    });

    it.each([
      ['본문이 null', null],
      ['후보가 없다', {}],
      ['후보가 비었다', { candidates: [] }],
    ])('%s: 응답이 비어 있다', async (_label, body) => {
      respondJson(body);

      await expect(create().generateTextWithSystem('s', 'u')).rejects.toThrow(
        'Gemini API 응답이 비어 있습니다.',
      );
    });

    it.each([
      ['content가 없다', { candidates: [{}] }],
      ['parts가 없다', { candidates: [{ content: {} }] }],
      ['parts가 비었다', { candidates: [{ content: { parts: [] } }] }],
    ])('%s: parts 없음', async (_label, body) => {
      respondJson(body);

      await expect(create().generateTextWithSystem('s', 'u')).rejects.toThrow(
        'Gemini API 응답 파싱 실패: parts 없음',
      );
    });

    it.each([
      ['text가 없다', undefined],
      ['text가 null이다', null],
      ['text가 빈 문자열이다', ''],
      ['text가 공백뿐이다', ' \n　'],
    ])('%s: text 없음', async (_label, text) => {
      respondJson(reply(text));

      await expect(create().generateTextWithSystem('s', 'u')).rejects.toThrow(
        'Gemini API 응답 파싱 실패: text 없음',
      );
    });

    // 옛 앱은 키가 비면 뜨지도 않았다(@NotBlank). 새 서버는 개발에서 비워 둘 수 있어서 요청 때 막는다.
    it('키가 없으면 요청을 보내지 않고 던진다', async () => {
      await expect(
        create({ GEMINI_API_KEY: undefined }).generateTextWithSystem('s', 'u'),
      ).rejects.toThrow('GEMINI_API_KEY');
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
