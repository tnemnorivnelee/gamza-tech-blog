import { BusinessException } from '../../common/error/business.exception.js';
import { ErrorCode } from '../../common/error/error-code.js';
import { isJavaBlank } from '../../common/spring-compat.js';
import type { ImageFile } from './image-storage.js';

// 옛 S3ImageStorageImpl.uploadFromUrl의 내려받는 부분이다(올리는 부분은 ImageStorage.uploadFile이 한다).
// HTTPS 주소만 받는다(옛 S3ImageValidator.validateAndParseUrl). 주소를 읽을 수 없거나 연결·응답 상태가 실패하면 모두 U011이다(옛 IOException을 바꾼 것).
// 옛 코드처럼 크기와 시간 제한은 두지 않는다(개선 후보 58번). 파일 이름은 주소 경로의 마지막 조각이고, 비면 image_<시각>이다.
export async function downloadImage(
  imageUrl: string,
  now: () => number = Date.now,
): Promise<ImageFile> {
  const url = parseHttpsUrl(imageUrl);
  let buffer: Buffer;
  try {
    const response = await fetch(imageUrl);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    // fetch는 이동을 끝까지 따라간다. 끝 주소가 HTTPS가 아니면 막는다(옛 Java 연결은 https → http 이동을 따라가지 않았다고 기억한다 [추정]).
    // 직접 만든 응답은 url이 비어 있다.
    if (response.url !== '' && !response.url.startsWith('https:'))
      throw new Error('HTTPS가 아닌 주소로 이동했습니다');
    buffer = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new BusinessException(
      ErrorCode.PROFILE_IMAGE_UPLOAD_FAILED,
      `URL 업로드 중 I/O 오류가 발생했습니다(${reason})`,
    );
  }
  // 옛 URI.getPath()는 퍼센트 인코딩을 푼 경로를 준다.
  const path = decode(url.pathname);
  const name = path.slice(path.lastIndexOf('/') + 1);
  return {
    originalName: isJavaBlank(name) ? `image_${now()}` : name,
    size: buffer.length,
    buffer,
  };
}

function parseHttpsUrl(imageUrl: string): URL {
  const invalid = (message: string) =>
    new BusinessException(ErrorCode.PROFILE_IMAGE_UPLOAD_FAILED, message);
  let url: URL;
  try {
    url = new URL(imageUrl);
  } catch {
    throw invalid('유효하지 않은 URL입니다.');
  }
  // URL은 프로토콜을 소문자로 바꿔 주므로 대소문자는 가리지 않는다(옛 equalsIgnoreCase).
  if (url.protocol !== 'https:') throw invalid('HTTPS 프로토콜만 허용됩니다.');
  return url;
}

const decode = (path: string) => {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};
