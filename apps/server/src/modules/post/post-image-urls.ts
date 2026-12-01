import { javaTrim } from '../../common/spring-compat.js';

// 마크다운 이미지 ![설명](주소)다. 주소에는 닫는 괄호가 없다고 본다(옛 정규식 그대로).
const MARKDOWN_IMAGE = /!\[[^\]]*\]\(([^)]+)\)/g;

// 옛 PostImageServiceUtil.extractImageUrls: 글 본문의 이미지 주소 중 이 서비스가 관리하는 것만 고른다.
// data:image/로 시작하는 주소(본문에 직접 넣은 이미지, 개선 후보 50번)와, http(s)로 시작하면서 이 저장소의 버킷 도메인이 든 주소다(ownsUrl).
// 나온 순서와 중복을 그대로 둔다. 앞뒤 공백은 Java의 trim처럼 지운다.
export function extractImageUrls(
  content: string,
  ownsUrl: (url: string) => boolean,
): string[] {
  const urls: string[] = [];
  for (const match of content.matchAll(MARKDOWN_IMAGE)) {
    const url = javaTrim(match[1]);
    if (url.startsWith('data:image/')) {
      urls.push(url);
    } else if (
      (url.startsWith('http://') || url.startsWith('https://')) &&
      ownsUrl(url)
    ) {
      urls.push(url);
    }
  }
  return urls;
}
