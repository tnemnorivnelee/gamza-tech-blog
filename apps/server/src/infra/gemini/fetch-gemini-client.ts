import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isJavaBlank, javaTrim } from '../../common/spring-compat.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { ChatClient } from './chat-client.js';

// 옛 gemini.api.base-url이다(application.yml에 적힌 값).
const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

// 옛 RestTemplateConfig는 연결 5초, 읽기 15초로 제한했다. fetch는 둘을 나눌 수 없어 요청 전체를 15초로 하나만 둔다.
// 시간이 지나면 fetch가 던져서 500이 된다(Gemini가 느릴 때 요청이 매달리지 않는다).
const TIMEOUT_MS = 15_000;

// 오류 응답 내용을 오류 메시지에 싣는 길이. 서버 로그에만 남고 응답에는 실리지 않는다(전역 필터).
const ERROR_BODY_LIMIT = 500;

// 외부 서버의 응답은 믿지 않고 모양을 확인한다(신뢰 경계).
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const asArray = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

// 연결 실패의 이유를 키가 새지 않게 적는다. undici는 원인을 cause에 두는데, 그 메시지에는 주소가 들어 있을 수 있어서(주소에 키가 있다) 싣지 않고
// 오류 이름과 시스템 오류 코드(ECONNREFUSED 등)만 쓴다.
function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return '알 수 없는 오류';
  const code = isRecord(error.cause) ? error.cause.code : undefined;
  return typeof code === 'string' ? `${error.name} ${code}` : error.name;
}

// 옛 GeminiApiClient와 GeminiRequest·GeminiResponse를 내장 fetch로 옮긴 구현이다. 시험은 전역 fetch를 가짜로 바꿔서 확인한다.
// 키는 옛 코드처럼 주소의 쿼리(?key=)로 보낸다(개선 후보 60번). 그래서 이 파일은 주소와 키를 오류 메시지·로그에 싣지 않는다.
@Injectable()
export class FetchGeminiClient extends ChatClient {
  constructor(
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {
    super();
  }

  async generateTextWithSystem(
    systemInstruction: string,
    userText: string,
  ): Promise<string> {
    // 옛 앱은 키가 비면 뜨지도 않았다(@NotBlank). 새 서버는 개발에서 비워 둘 수 있어서 요청 때 막는다(운영은 부팅 때 막는다).
    const key = this.config.get('GEMINI_API_KEY', { infer: true });
    if (!key)
      throw new Error(
        'Gemini API 키가 설정되지 않았다(GEMINI_API_KEY를 설정해야 한다).',
      );
    const model = this.config.get('GEMINI_MODEL', { infer: true });
    const url = `${BASE_URL}/models/${model}:generateContent?key=${encodeURIComponent(key)}`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        // 옛 요청 모양: system_instruction과 contents(조각 하나). 역할(role)은 보내지 않는다.
        body: JSON.stringify({
          system_instruction: { parts: [{ text: systemInstruction }] },
          contents: [{ parts: [{ text: userText }] }],
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new Error(`Gemini API 호출 실패: ${reasonOf(error)}`);
    }

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(
        `Gemini API 호출 실패: HTTP ${response.status} / ${body.slice(0, ERROR_BODY_LIMIT)}`,
      );
    }

    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw new Error('Gemini API 호출 실패: 응답을 읽을 수 없다');
    }

    // 첫 후보의 첫 조각만 쓴다(옛 getCandidates().get(0), getParts().get(0)).
    const candidates = isRecord(data) ? asArray(data.candidates) : [];
    if (candidates.length === 0)
      throw new Error('Gemini API 응답이 비어 있습니다.');
    const content = isRecord(candidates[0]) ? candidates[0].content : undefined;
    const parts = isRecord(content) ? asArray(content.parts) : [];
    if (parts.length === 0)
      throw new Error('Gemini API 응답 파싱 실패: parts 없음');
    const text = isRecord(parts[0]) ? parts[0].text : undefined;
    if (typeof text !== 'string' || isJavaBlank(text))
      throw new Error('Gemini API 응답 파싱 실패: text 없음');
    return javaTrim(text);
  }
}
