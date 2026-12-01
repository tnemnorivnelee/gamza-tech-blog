import { isJavaBlank } from '../../common/spring-compat.js';

// 옛 PostUtil의 GitHub 경로·커밋 메시지 규칙이다. 글은 사용자 저장소 GamzaTechBlog의 PotatoStudy/<첫 태그>/<글번호>-<제목>.md로 커밋된다.
export const BLOG_REPO_NAME = 'GamzaTechBlog';
const BASE_DIR = 'PotatoStudy';
const FALLBACK_TAG = 'etc';
const UNTITLED = 'untitled';

type Tags = readonly (string | null)[] | null | undefined;

// 첫 태그다. 태그가 없거나 첫 태그가 비었으면 etc다. 첫 태그가 비어도 두 번째로 넘어가지 않는다(옛 primaryTag).
export function primaryTag(tags: Tags): string {
  const first = tags?.[0];
  return first == null || isJavaBlank(first) ? FALLBACK_TAG : first;
}

// 옛 sanitize: 비었으면 untitled, 영문·숫자·_·한글(완성형과 자모)이 아닌 글자가 이어진 곳은 _ 하나로 바꾼다.
// Java의 \w는 ASCII만 본다(JS도 같다). u 플래그는 이모지 같은 BMP 밖 글자를 한 글자로 세려는 것이다(어차피 _ 하나로 합쳐진다).
function sanitize(text: string | null): string {
  if (text == null || isJavaBlank(text)) return UNTITLED;
  return text.replace(/[^\w가-힣ㄱ-ㅎㅏ-ㅣ]+/gu, '_');
}

// 파일 이름 "<글번호>-<제목>.md"다.
export const postFileName = (postId: bigint, title: string | null) =>
  `${postId}-${sanitize(title)}.md`;

// 글 파일의 경로다. 태그 폴더 이름도 같은 규칙으로 바꾼다.
export const postPath = (postId: bigint, title: string | null, tags: Tags) =>
  `${BASE_DIR}/${sanitize(primaryTag(tags))}/${postFileName(postId, title)}`;

// 커밋 메시지다. 요청의 메시지가 비어 있지 않으면 그대로 쓰고, 비면 "<Add|Update|Delete>: [<첫 태그>] <제목>"이다(옛 messageOrDefault).
// 기본 메시지의 태그와 제목은 경로와 달리 바꾸지 않은 원래 글자다.
export function commitMessageOrDefault(
  explicit: string | null | undefined,
  action: 'Add' | 'Update' | 'Delete',
  tags: Tags,
  title: string,
): string {
  if (explicit != null && !isJavaBlank(explicit)) return explicit;
  return `${action}: [${primaryTag(tags)}] ${title}`;
}
