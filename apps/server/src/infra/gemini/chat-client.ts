// Gemini에 보내는 요청의 계약이다(옛 GeminiApiClient). 운영 구현은 FetchGeminiClient이고, 시험은 가짜를 끼워 Gemini를 실제로 부르지 않는다.
// interface는 실행할 때 사라져서 Nest가 "무엇을 넣어 줄지" 알 수 없다. 남아 있는 추상 클래스를 이름표로 쓴다(GithubClient와 같은 방식).
export abstract class ChatClient {
  // 시스템 지시문과 사용자 글로 답 한 개를 받는다. 모든 실패(HTTP 오류, 빈 응답, 연결·시간 초과, 키 없음)는 일반 Error다.
  // 옛 코드도 IllegalStateException이었고, 전역 예외 필터가 500 C004로 바꾼다.
  abstract generateTextWithSystem(
    systemInstruction: string,
    userText: string,
  ): Promise<string>;
}
