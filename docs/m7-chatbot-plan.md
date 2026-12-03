# M7 챗봇 계획

작성일 2026-12-03 · 상태: 구현됨(7절) · 이슈 #86 · 관련: `backend-plan.md` 1절·12절, `improvement-candidates.md` 60~61번

확인 기준: 옛 백엔드 `potato-club/GamzaTechBlog-back`의 `master`를 읽기만 했다(코드를 실행하지 않았다). 옛 설정 파일(`application.yml`)은 챗봇·Gemini 구역만 읽었다. 표시: **[확인함]**, **[추정]**, **[제안]**, **[미검증]**

## 1. 한눈에 보기

M7은 챗봇 API **한 개**를 옛 서버와 같은 동작으로 옮기는 일이다.

| 항목 | 내용 |
|---|---|
| API | `POST /api/v1/ai/chat` (`chat`), 접근 규칙 표에서 공개, 프론트 계약에 있음 |
| 요청 | `{ message }` (`@NotBlank`, `@Size(max = 2000)`) |
| 응답 | `{ content }`. **`ResponseDto`로 감싸지 않는다**(옛 컨트롤러가 `ResponseEntity<ChatMessageResponse>`를 그대로 돌려줬다). 프론트 계약의 `chat`도 `ChatMessageResponse`다 **[확인함]** |
| 외부 서비스 | Gemini(`generateContent`), Redis(응답 캐시) |
| 새 환경변수 | `GEMINI_API_KEY`, `GEMINI_MODEL`, `CHATBOT_CACHE_TTL_SECONDS` |

## 2. 옛 동작 [확인함: 코드와 설정]

읽은 파일: `GamzaChatController`, `GamzaChatService`, `GeminiApiClient`, `ChatMessageRequest`·`ChatMessageResponse`, `GeminiRequest`·`GeminiResponse`, `ChatbotProperties`, `GeminiProperties`, `RestTemplateConfig`, `RedisConfig`, `application.yml`(챗봇·Gemini·Redis 구역).

1. **요청 검사**: 컨트롤러의 `@Valid`가 `@NotBlank`(메시지 없음·공백뿐이면 거부)와 `@Size(max = 2000)`를 본다. 위반하면 400 `C001`이다. 서비스가 같은 검사를 한 번 더 한다(`isBlank`, 길이 2000 초과). 서비스의 `IllegalArgumentException`은 전역 처리기의 catch-all에서 500 `C004`가 된다. 옛 `GlobalExceptionHandler`가 따로 처리하는 것은 `MethodArgumentNotValid`(400), 인자 타입 불일치(400), 메서드 불허(405), `AccessDenied`, `BusinessException`뿐이고 나머지 `Exception`은 모두 500이다. `IllegalArgumentException`·`IllegalStateException` 전용 처리기는 없다 **[확인함: 처리기를 다시 읽음]**.
   - `@NotBlank`는 Java의 `trim`(U+0020 이하를 지움) 기준이고, 서비스의 `isBlank`는 `Character.isWhitespace` 기준이라 서로 다르다. 전각 공백(`U+3000`)뿐인 글은 컨트롤러를 통과하고 서비스에서 500이 된다. 새 서버도 같다.
   - 길이는 `strip` 전의 글로 잰다. 그 뒤 `strip()`(앞뒤 `Character.isWhitespace`)한 글을 쓴다.
2. **질문 문장**: 시스템 지시문(설정 `gamza.chatbot.system`)은 그대로 `system_instruction`으로, 사용자 문장은 Java 텍스트 블록(안내 두 줄 + `[블로그 요약]` + `[사용자 질문]`)에 블로그 요약(설정 `blog-brief`)과 글을 넣어 만든다. 텍스트 블록은 끝에 줄바꿈이 붙는다.
3. **응답 캐시**: `cacheTtlSeconds > 0`일 때만 쓴다. **옛 `master`의 값은 `0`이라 꺼져 있다** **[확인함]**. 켜면 키는 `gzb:chat:cache:v1:` + SHA-256(시스템 지시문 + `"\n---\n"` + 질문 문장)의 URL-safe Base64(패딩 없음), 값은 답 글, 만료는 설정 초다. 읽기·쓰기에서 `DataAccessException`(Redis 오류)은 삼킨다(읽기는 "없음", 쓰기는 무시). 값이 공백뿐이면 없는 것으로 본다. 연결은 앱의 Redis 하나(DB 번호 지정 없음)를 다른 용도와 나눠 쓴다.
4. **Gemini 호출**: `POST {base-url}/models/{model}:generateContent?key={키}`. 기본 주소 `https://generativelanguage.googleapis.com/v1beta`, 모델 `gemini-2.5-flash`, 키는 환경변수 `GEMINI_API_KEY`(`@NotBlank`라서 비면 앱이 뜨지 않았다). 본문은 `{system_instruction:{parts:[{text}]}, contents:[{parts:[{text}]}]}`이고 `role`은 보내지 않는다. 연결 5초, 읽기 15초 제한이 있었다.
5. **Gemini 응답 읽기**: 첫 후보의 첫 조각의 `text`를 `trim()`해서 쓴다. HTTP 오류, 빈 응답, `parts` 없음, `text` 없음·공백뿐은 모두 `IllegalStateException`이고 연결·시간 초과 같은 오류도 그대로 올라와 500 `C004`다.
6. **횟수 제한**: 설정(`rate-limit-max-requests` 20, `rate-limit-window-seconds` 60)은 `ChatbotProperties`에만 있고 **읽는 코드가 없다**. 코드 검색으로 `getRateLimitMaxRequests`·`getRateLimitWindowSeconds`가 저장소 어디에도 없고 `ChatbotProperties`는 `GamzaChatService`만 가져다 쓰는 것을 확인했다 **[확인함: GitHub 코드 검색, 색인이 완전하다는 보장은 없다]**. 이식하지 않는다(`backend-plan.md` 12절).

## 3. 새 서버의 구조

```
apps/server/src/
  infra/gemini/
    chat-client.ts          추상 클래스 ChatClient (generateTextWithSystem). GithubClient와 같은 방식
    fetch-gemini-client.ts  내장 fetch 구현. 시험은 가짜 fetch로 요청·응답 모양을 확인한다
    gemini.module.ts
  modules/chat/
    chat.controller.ts      POST /api/v1/ai/chat (@Public, 상태 200, 응답을 감싸지 않음)
    chat.service.ts         글 다듬기, 질문 문장, 응답 캐시, Gemini 호출
    chat.module.ts
    chatbot-prompt.ts       옛 yml의 시스템 지시문·블로그 요약과 질문 문장 틀
    dto/chat-message-request.dto.ts   검증 함수(옛 @NotBlank + @Size)
    dto/chat-message-response.dto.ts
  common/spring-compat.ts   javaStrip 추가(Java String.strip)
```

- 요청 검사는 서비스에 가기 전에 컨트롤러가 한다(다른 컨트롤러와 같다). 검사 순서·메시지·값은 소개 작성(`validateIntroCreateRequest`)과 같은 방식이다.
- 컨트롤러는 `@Ok*` 데코레이터를 쓰지 않는다. 그 데코레이터는 응답을 `ResponseDto`로 감싼 문서를 만드는데, 이 API는 감싸지 않아서 `@HttpCode(200)`과 `@ApiOkResponse({ type: ChatMessageResponse })`를 직접 적는다.
- 모든 실패(Gemini 오류, 빈 응답, 시간 초과, 키 없음, 방어 검사)는 일반 `Error`다. 전역 필터가 500 `C004`로 바꾸고 서버 로그에만 내용을 남긴다. 키가 든 주소는 오류 메시지·로그에 싣지 않는다.

## 4. 환경변수

| 이름 | 기본값 | 운영 | 옛 설정 |
|---|---|---|---|
| `GEMINI_API_KEY` | 없음 | **필수** | `gemini.api.key` (`${GEMINI_API_KEY}`, 필수) |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | 선택 | `gemini.api.model` (옛 값은 `gemini-2.5-flash`, 6절) |
| `CHATBOT_CACHE_TTL_SECONDS` | `0` (정수, 0 이상) | 선택 | `gamza.chatbot.cache-ttl-seconds` |

- 기본 주소(`https://generativelanguage.googleapis.com/v1beta`)와 시간 제한은 코드의 상수다(바뀔 일이 적다).
- 옛 서버는 키가 비면 뜨지도 않았다. 새 서버는 운영(`NODE_ENV=production`)에서만 부팅 때 막고, 개발에서는 비워 두면 서버는 뜨지만 챗봇 요청이 500이다(이미지 저장소·GitHub 로그인 설정과 같은 방식). 즉 **키가 생기기 전에는 운영 모드로 서버를 띄울 수 없다**(옛 서버와 같다). CI와 개발용 Compose는 운영 모드로 띄우지 않아서 지금은 영향이 없다.
- `GEMINI_MODEL`을 설정으로 둔 이유: Google이 모델을 내릴 수 있는데 그때 코드를 고치지 않으려는 것이다. 옛 Spring도 환경변수로 덮어쓸 수 있었다. 기본값을 옛 모델에서 바꾼 이유는 6절.

## 5. 옛 서버와 다른 점

- 기본 모델이 옛 `gemini-2.5-flash`가 아니라 `gemini-3.5-flash-lite`다(6절). 환경변수로 바꿀 수 있다.
- 키를 안 줘도 개발 서버가 뜬다(위). 운영은 같다.
- 연결 5초 + 읽기 15초 제한을 요청 전체 15초 하나로 옮겼다(`fetch`는 둘을 나눌 수 없다).
- Redis 읽기·쓰기 실패를 삼키는 것은 같지만, 새 서버는 경고 로그를 남긴다(옛 코드는 아무것도 남기지 않았다).
- 오류 메시지에 연결 실패의 원인 글을 싣지 않고 오류 이름과 시스템 오류 코드만 싣는다(원인 글에 키가 든 주소가 들어갈 수 있다).
- Gemini 응답의 `text`가 문자열이 아닌 숫자일 때 옛 Jackson은 문자열로 바꿔 받았지만 새 서버는 오류로 본다(Gemini가 숫자를 줄 일은 없다고 본다 **[추정]**).
- 그 밖의 눈에 보이는 동작(응답 모양, 상태 코드, 검사 규칙, 캐시 키)은 옛 서버와 같다.

## 6. 미검증

- **진짜 Gemini를 1회 불러서 확인했다(2026-12-03, 사용자 승인).** 사용자의 새 키로 로컬 서버(빌드한 `dist/main.js`)에서 `POST /api/v1/ai/chat`에 질문 하나(`안녕하세요, 이 블로그는 뭐예요?`)를 보냈다. HTTP 200, 약 1.3초, 응답은 `{content}`였다. 기본 모델 `gemini-3.5-flash-lite`가 무료 키로 동작하고, 요청 모양(주소, 본문, 키를 쿼리로)과 응답 읽기가 실제로 맞았다. 답은 시스템 지시문대로 한국어이고 블로그 요약을 썼으며 **제작자 이름 세 명을 말했다**(블로그 소개를 물으면 나온다). 서버 로그에 경고·오류가 없었고 로그와 응답에 키가 섞이지 않았다. 호출은 이 한 번뿐이라 오류 응답, 한도 초과(429), 시간 초과는 실제로 보지 못했다(가짜 `fetch` 시험으로만 본다).
- **기본 모델을 `gemini-3.5-flash-lite`로 정했다(사용자 요청, 2026-12-03).** 옛 모델 `gemini-2.5-flash`는 쓸 수 있는지 검색 결과가 엇갈렸다([모델 지원 중단 문서](https://ai.google.dev/gemini-api/docs/deprecations), [포럼의 404 보고](https://discuss.ai.google.dev/t/gemini-2-5-flash-and-gemini-2-5-flash-lite-returning-404-no-longer-available-today-july-9-contradicts-oct-16-2026-shutdown-date/174267)). 그래서 사용자의 로그인된 브라우저에서 AI Studio의 비율 제한 화면을 직접 읽었다(프로젝트 1개, "무료 등급", 모든 모델 보기). 그 표에 **`Gemini 2.5 Flash`는 없었다**. 무료 등급의 한도(프로젝트 단위, 그 시점의 값이고 Google이 "보장되지 않는다"고 한 값이다):

  | 모델 | 분당 요청 | 분당 토큰 | 하루 요청 |
  |---|---|---|---|
  | **Gemini 3.5 Flash Lite**, Gemini 3.1 Flash Lite | 15 | 250K | **500** |
  | Gemini 2.5 Flash Lite | 10 | 250K | 20 |
  | Gemini 3 Flash, 3.6 Flash, 3.8 Flash, 4 Hydrogen | 5 | 250K | 20 |
  | Gemma 4 26B, 31B | 30 | 16K | 14.4K |
  | Gemini 2 Flash, 2 Flash Lite, 3.1 Pro, 4 Neon·Carbon·Argon | 0 | 0 | 0 (무료 없음) |

  "옛 모델과 비슷한 수준이면서 무료 이용량이 많은 모델"이라는 기준으로 보면, 하루 20회짜리 Flash들은 너무 적고, Flash Lite 중 3.5와 3.1은 한도가 같아서 더 새로운 3.5를 골랐다. Gemma 4는 하루 요청은 많지만 분당 토큰이 16K라 요청 하나가 2~3K 토큰이면 분당 여섯 번 안팎이고 **[추정]**, Gemma가 `system_instruction`을 받는지 확인하지 못했고 품질도 낮을 것이라 뺐다. Flash Lite는 Flash보다 한 단계 가벼워서 어려운 질문의 답은 못할 수 있지만, 이 챗봇은 블로그 소개를 묻는 짧은 질문이라 괜찮다고 본다 **[추정]**. 모델 이름(`gemini-3.5-flash-lite`)은 표의 이름과 공식 가격 페이지의 글에서 옮겼고, 실제 호출로 동작을 확인했다(위).
- 운영 서버가 `master`와 같은 설정(시스템 지시문, 블로그 요약, 캐시 만료 0)이었는지 모른다. 옛 Spring은 설정을 환경변수로 덮어쓸 수 있었고 운영 배포 설정은 읽지 못했다.
- 시스템 지시문과 블로그 요약에는 옛 `master`의 글이 그대로 들어 있다(제작자 이름 세 명, "프로젝트" 기능 안내 포함). 1차 범위 밖인 프로젝트 API가 없어도 지시문은 그대로다.
- Redis가 닿지 않을 때 `ioredis`가 얼마나 기다리고 던지는지는 시험하지 않았다. 캐시가 꺼져 있으면(기본) Redis를 아예 부르지 않는다.

## 7. 구현 결과 [확인함]

옛 코드를 명세로 삼아 **시험을 먼저 쓰고**(구현 파일이 없어서 실패하는 것을 확인) 구현했다.

**만든 것**
- 챗봇 API `POST /api/v1/ai/chat`, `ChatClient`(추상 클래스)와 내장 `fetch` 구현, `ChatService`(글 다듬기, 질문 문장, 응답 캐시), 요청 검사, 응답 DTO, 두 모듈(`GeminiModule`, `ChatModule`).
- `javaStrip`(Java `String.strip`)을 `spring-compat.ts`에 더했다. `javaTrim`과 기준이 다르다(전각 공백은 지우고 NUL은 남긴다).
- 환경변수 세 개(4절)와 `.env.example`.
- 계약 시험의 `TRIAL`에 `chat`을 더했다. 계약 48개 중 비교하는 것이 36개에서 37개가 됐다. 접근 규칙(공개)은 진짜 `AppModule`의 컨트롤러로 확인한다.

**시험**: 새 시험 5개 파일, 전체 1754개(67개 파일) → 1838개(72개 파일).
- 요청 검사(`@NotBlank`는 Java `trim` 기준, `@Size`는 UTF-16 길이, 이모지는 두 칸, 공백뿐인 2001자는 오류 둘).
- 서비스: 방어 검사(전각 공백뿐인 글은 컨트롤러를 지나 여기서 500), 길이는 `strip` 전 기준, 질문 문장의 글자(끝의 줄바꿈 포함), `%` 서식 글자, 캐시 켜짐·꺼짐·적중·공백 값·읽기/쓰기 실패 삼키기. **캐시 키는 파이썬으로 따로 계산한 값 두 개로 고정했다**(옛 yml과 Java 텍스트 블록의 글자에서 계산하므로 TS 구현과 독립이다).
- Gemini 클라이언트(가짜 `fetch`): 주소·머리글·본문 모양, 모델 설정, 시간 제한 신호, 응답 읽기(첫 후보·첫 조각, `trim`), 실패 모양 아홉 가지, **오류 메시지·스택·원인에 키가 들어가지 않음**.
- 컨트롤러(HTTP): 토큰 없이 200, 틀린 토큰이 있어도 200, 응답은 `{content}`만, 400 `C001` 세 가지와 길이, 500 `C004`에 내부 내용이 없음.
- **진짜 Redis**(`chat.service.redis.spec.ts`): 한글·줄바꿈·이모지 답이 그대로 저장되고, 실제 만료가 걸리고, 두 번째 호출이 적중한다. 만료 0이면 아무것도 쓰지 않는다. 시험이 만든 키만 지운다.

**일부러 망가뜨려 보기**: 코드와 모듈 연결을 망가뜨린 27가지와 진짜 Redis 시험용 2가지를 모두 잡았다. 처음에 하나가 살아남았다: `AppModule`에서 `ChatModule`을 빼도 어떤 시험도 실패하지 않았다. 원인은 `app.module.spec.ts`가 컨트롤러 일곱 개를 손으로 적은 목록으로만 확인한 것이다(M6-7에서 찾은 글 이미지·프로필 이미지 구멍과 같은 종류다). 목록을 없애고 `src`의 `*.controller.ts`를 모두 찾아 앱에 등록됐는지 보게 바꿨다. 이제 새 컨트롤러를 만들고 모듈 등록을 잊으면 이 시험이 실패한다.

**확인**: `lint`, `typecheck`, `test`, `build` 통과. 개발 DB의 표별 개수와 개발 Redis의 `cache:*`·`gzb:chat:*` 키는 시험 전후로 같다(0개).

**못 본 것**: 6절. 진짜 Gemini의 오류·한도 초과(429)·시간 초과 응답, 운영 서버의 실제 설정.
