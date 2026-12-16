import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CommonModule } from './common/common.module.js';
import { validateEnv } from './config/env.validation.js';
import { AdmissionModule } from './modules/admission/admission.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { ChatModule } from './modules/chat/chat.module.js';
import { CommentModule } from './modules/comment/comment.module.js';
import { IntroModule } from './modules/introduction/intro.module.js';
import { LikeModule } from './modules/like/like.module.js';
import { PostImageModule } from './modules/post-image/post-image.module.js';
import { PostModule } from './modules/post/post.module.js';
import { ProjectModule } from './modules/project/project.module.js';
import { ProfileImageModule } from './modules/profile-image/profile-image.module.js';
import { TagModule } from './modules/tag/tag.module.js';
import { UserModule } from './modules/user/user.module.js';

// 앱의 뿌리 모듈. Nest는 기능을 모듈 단위로 묶고, imports에 적은 모듈이 앱에 붙는다.
@Module({
  imports: [
    // 부팅 때 환경변수를 읽어 validateEnv로 검증한다. isGlobal이라 어느 모듈에서든 ConfigService로 값을 꺼낸다.
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    CommonModule, // 전역 예외 필터
    AuthModule, // 토큰 발급·검증
    UserModule, // 사용자 저장소(가드·로그인)와 프로필·활동·공개 프로필·승인 대기 목록 조회
    PostModule, // 글 목록·상세·인기·홈 피드 조회
    TagModule, // 태그 목록 조회
    IntroModule, // 소개 목록 조회
    ProjectModule, // 프로젝트 목록 조회
    CommentModule, // 내 댓글 목록 조회
    LikeModule, // 내 좋아요 목록·좋아요 여부 조회
    PostImageModule, // 글 이미지 업로드(임시 폴더)
    ProfileImageModule, // 프로필 이미지 바꾸기·지우기
    ChatModule, // 챗봇(Gemini)
    AdmissionModule, // 합격 결과 조회
  ],
})
export class AppModule {}
