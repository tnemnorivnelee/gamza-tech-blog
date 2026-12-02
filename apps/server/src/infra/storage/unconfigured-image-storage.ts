import { Injectable } from '@nestjs/common';
import { ImageStorage } from './image-storage.js';

// S3_BUCKET이 없을 때(개발에서 비워 둔 경우)의 연결이다. 이미지 저장소가 설정되지 않은 상태다.
// 조용히 성공한 척하지 않고(메모리 가짜로 대신하면 올린 파일이 재시작과 함께 사라진다) 일반 Error를 던져서,
// 전역 예외 필터가 500 C004로 응답하고 서버 로그에 이 메시지를 남기게 한다.
@Injectable()
export class UnconfiguredImageStorage extends ImageStorage {
  uploadFile(): Promise<string> {
    return Promise.reject(notConfigured());
  }

  deleteByUrl(): Promise<void> {
    return Promise.reject(notConfigured());
  }

  move(): Promise<string> {
    return Promise.reject(notConfigured());
  }

  // 버킷이 없으니 어떤 주소도 이 저장소의 이미지가 아니다. 글 작성은 본문의 이미지를 옮기지 않는다.
  // 글 수정은 전에 저장한 이미지 행을 모두 "안 쓰는 이미지"로 보고 deleteByUrl을 불러 500으로 실패한다(이미지가 없는 글은 고칠 수 있다).
  ownsUrl(): boolean {
    return false;
  }
}

const notConfigured = () =>
  new Error('이미지 저장소가 설정되지 않았다(S3_BUCKET을 설정해야 한다).');
