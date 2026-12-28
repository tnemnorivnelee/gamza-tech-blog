import { Controller, Delete } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiParam } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { ResponseDto } from '../../src/common/dto/response.dto.js';
import { OkVoid } from '../../src/common/swagger/api-decorators.js';
import { setupSwagger } from '../../src/common/swagger/setup-swagger.js';
import { AdmissionController } from '../../src/modules/admission/admission.controller.js';
import { AdmissionService } from '../../src/modules/admission/admission.service.js';
import { AuthController } from '../../src/modules/auth/auth.controller.js';
import { AuthService } from '../../src/modules/auth/auth.service.js';
import type { RequestWithUser } from '../../src/modules/auth/current-user.decorator.js';
import { JwtTokenService } from '../../src/modules/auth/jwt-token.service.js';
import { ChatController } from '../../src/modules/chat/chat.controller.js';
import { ChatService } from '../../src/modules/chat/chat.service.js';
import { CommentController } from '../../src/modules/comment/comment.controller.js';
import { CommentService } from '../../src/modules/comment/comment.service.js';
import { IntroController } from '../../src/modules/introduction/intro.controller.js';
import { IntroService } from '../../src/modules/introduction/intro.service.js';
import { LikeController } from '../../src/modules/like/like.controller.js';
import { LikeService } from '../../src/modules/like/like.service.js';
import { PostImageController } from '../../src/modules/post-image/post-image.controller.js';
import { PostImageService } from '../../src/modules/post-image/post-image.service.js';
import { PostController } from '../../src/modules/post/post.controller.js';
import { PostWriteService } from '../../src/modules/post/post-write.service.js';
import { PostService } from '../../src/modules/post/post.service.js';
import { ProjectController } from '../../src/modules/project/project.controller.js';
import { ProjectService } from '../../src/modules/project/project.service.js';
import { ProfileImageController } from '../../src/modules/profile-image/profile-image.controller.js';
import { ProfileImageService } from '../../src/modules/profile-image/profile-image.service.js';
import { TagController } from '../../src/modules/tag/tag.controller.js';
import { TagService } from '../../src/modules/tag/tag.service.js';
import { AdminUserController } from '../../src/modules/user/admin-user.controller.js';
import { UserController } from '../../src/modules/user/user.controller.js';
import { UserService } from '../../src/modules/user/user.service.js';

const int64 = { type: 'integer', format: 'int64' } as const;

// 계약 시험용 가짜 컨트롤러. 아직 옮기지 않은 쓰기 작업(합격 결과 삭제)을 흉내 낸다.
// 실제 컨트롤러가 생기면 해당 작업을 지우고 실제 컨트롤러로 시험한다.
@Controller('api/admissions')
class FakeAdmissionController {
  // 메서드 이름이 예약어 `delete`다. 생성기는 이것을 `_delete`로 바꾼다.
  @ApiOperation({ summary: '합격/불합격 결과 삭제 (ADMIN)' })
  @Delete('admin/:admissionId')
  @OkVoid()
  @ApiParam({ name: 'admissionId', ...int64 })
  delete() {
    return ResponseDto.of('합격/불합격 결과가 삭제되었습니다.');
  }
}

// 인증·글·태그·소개·사용자·댓글·좋아요·이미지·챗봇 컨트롤러는 실제 클래스를 쓴다. 명세는 데코레이터만으로 만들어지므로 의존하는 부품은 빈 가짜로 채운다.
// AuthModule을 통째로 넣으면 전역 가드가 따라와서 위 가짜 컨트롤러의 응답 시험이 로그인을 요구하게 된다.
export async function createFakeApp() {
  const moduleRef = await Test.createTestingModule({
    controllers: [
      FakeAdmissionController,
      AdmissionController,
      AuthController,
      PostController,
      TagController,
      IntroController,
      ProjectController,
      UserController,
      AdminUserController,
      CommentController,
      LikeController,
      PostImageController,
      ProfileImageController,
      ChatController,
    ],
    providers: [
      { provide: AdmissionService, useValue: {} },
      { provide: AuthService, useValue: {} },
      { provide: JwtTokenService, useValue: {} },
      { provide: PostService, useValue: {} },
      { provide: PostWriteService, useValue: {} },
      { provide: TagService, useValue: {} },
      { provide: IntroService, useValue: {} },
      { provide: ProjectService, useValue: {} },
      { provide: UserService, useValue: {} },
      { provide: PostImageService, useValue: {} },
      { provide: ProfileImageService, useValue: {} },
      { provide: ChatService, useValue: {} },
      // 댓글은 진짜 컨트롤러가 응답한다. 서비스만 값을 돌려주는 가짜다(요청의 글 번호를 댓글 번호로 돌려준다).
      {
        provide: CommentService,
        useValue: {
          addComment: (_githubId: string, postId: bigint) =>
            Promise.resolve({ commentId: Number(postId), replies: [] }),
          deleteComment: () => Promise.resolve(),
        },
      },
      { provide: LikeService, useValue: {} },
      { provide: ConfigService, useValue: {} },
    ],
  }).compile();
  const app = moduleRef.createNestApplication();
  // 가드가 없는 앱이라 로그인한 사용자를 흉내 낸다. 진짜 컨트롤러의 @CurrentUser()가 request.user를 읽는다.
  app.use((request: RequestWithUser, _response: unknown, next: () => void) => {
    request.user = { githubId: 'contract-test', role: 'USER', sid: 'contract' };
    next();
  });
  setupSwagger(app);
  await app.listen(0);
  return app;
}
