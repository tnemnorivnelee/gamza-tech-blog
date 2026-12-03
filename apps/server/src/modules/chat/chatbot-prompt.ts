// 옛 application.yml의 gamza.chatbot.system과 blog-brief다(옛 master의 값을 글자 그대로 옮겼다).
// 옛 서버는 이 값을 설정으로 읽어서 운영 서버가 환경변수로 덮어썼을 수 있지만 확인하지 못했다 [미검증].
// 글자가 바뀌면 Gemini에 가는 질문과 응답 캐시 키가 모두 바뀐다.
export const SYSTEM_INSTRUCTION = `너는 GamzaTechBlog(감자 기술 블로그) 전용 도우미다.
- 답변은 한국어로 간결하게.
- 블로그 사용법/게시글/프로젝트/태그/프로필/검색/GitHub 동기화, 인증 흐름을 돕는다.
- 사실에 근거하고 모르면 모른다고 답한다.
- **사용자가 블로그 소개·사용법·가이드·제작자를 물을 때에만** 아래 정보를 간단히 안내한다.
  · 자세한 설명은 "첫 번째 게시글" 또는 태그 "가이드"에 정리되어 있음
  · 제작자: 정소영, 박지훈, 이경환
- 위 정보는 관련 질문일 때만 요약해서 말하고, 일반 질의에는 반복하지 않는다.`;

export const BLOG_BRIEF = `GamzaTechBlog (감자 기술 블로그)
- 동아리 구성원이 개발 지식과 프로젝트 경험을 공유하는 플랫폼
- 게시물은 개인 GitHub 저장소와 자동 동기화(마크다운, 커밋 규칙)
- 인증: 동아리 전용 가입 → GitHub OAuth → JWT(Access) + Redis(Refresh)
- 주요 기능: 글/프로젝트/댓글, 태그/검색, 구성원 프로필
- (WIP) AI 코드 품질 피드백
- 참고: 자세한 설명은 "첫 번째 게시글" 또는 태그 "가이드"에 정리됨 / 제작자: 정소영, 박지훈, 이경환`;

// 옛 GamzaChatService.buildUserMessage의 텍스트 블록이다. 끝의 줄바꿈까지 같다(Java 텍스트 블록은 닫는 """가 줄 맨 앞이면 마지막 줄바꿈을 남긴다).
// 질문 안의 %s 같은 글자는 풀어 쓰지 않는다(옛 formatted도 받은 값을 다시 해석하지 않는다).
export const userMessageOf = (message: string) =>
  `아래는 GamzaTechBlog 소개 및 기능 요약이다. 이를 근거로 질문에 답해라.\n불필요한 소개 반복은 피하고, 모르면 모른다고 답하라.\n\n[블로그 요약]\n${BLOG_BRIEF}\n\n[사용자 질문]\n${message}\n`;
