import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBody, ApiOperation } from '@nestjs/swagger';
import type { Response } from 'express';
import { ResponseDto } from '../../common/dto/response.dto.js';
import { parsePageable } from '../../common/pageable.js';
import {
  ApiPageable,
  OkOf,
  OkString,
} from '../../common/swagger/api-decorators.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { Public, Roles } from '../auth/access.decorator.js';
import { expireAccessCookie, expireAuthCookies } from '../auth/auth-cookie.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AccessClaims } from '../auth/jwt-token.service.js';
import { readProfileRequest } from './dto/profile-request.js';
import { UpdateProfileRequest } from './dto/update-profile-request.dto.js';
import { UserActivityResponse } from './dto/user-activity-response.dto.js';
import { UserProfileRequest } from './dto/user-profile-request.dto.js';
import { UserProfileResponse } from './dto/user-profile-response.dto.js';
import { UserPublicProfileResponse } from './dto/user-public-profile-response.dto.js';
import { UserService } from './user.service.js';

// 옛 공개 프로필에는 @PageableDefault가 없어서 Spring의 기본 크기 20이다(다른 목록은 10).
const PUBLIC_PROFILE_PAGE_SIZE = 20;

// @Controller: 이 클래스의 메서드들이 /api/v1/users 아래 라우트가 된다. 생성자의 UserService는 Nest가 찾아 넣어 준다(주입).
@Controller('api/v1/users')
export class UserController {
  constructor(
    private readonly users: UserService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  // 기본 규칙(로그인 필요)이라 데코레이터가 없다. 가드가 request.user를 붙여 두고, @CurrentUser()가 꺼낸다.
  @ApiOperation({ summary: '정보 조회' })
  @Get('me/get/profile')
  @OkOf(UserProfileResponse)
  async getCurrentUserProfile(@CurrentUser() user: AccessClaims) {
    return ResponseDto.of(
      '프로필 조회 성공',
      await this.users.getCurrentUserProfile(user.githubId),
    );
  }

  // 기본 규칙(USER, ADMIN)이다. 요청 내용은 서비스에 가기 전에 검사한다(옛 @Valid): 위반하면 400 C001이다.
  // 성공하면 그 사용자의 userProfile 캐시를 지운다.
  @ApiOperation({ summary: '정보 업데이트(마이페이지용)' })
  @Put('me/update/profile')
  @ApiBody({ type: UpdateProfileRequest })
  @OkOf(UserProfileResponse)
  async updateProfile(
    @CurrentUser() user: AccessClaims,
    @Body() body: UpdateProfileRequest,
  ) {
    const fields = readProfileRequest(body, { emailRequired: true });
    return ResponseDto.of(
      '프로필이 수정되었습니다',
      await this.users.updateProfile(user.githubId, fields),
    );
  }

  // 기본 규칙(USER, ADMIN)이다. 글·댓글·좋아요·프로필 이미지 같은 딸린 데이터를 모두 지우고, 성공하면 data 없이 메시지만 준다.
  // 자기소개를 쓴 사용자는 옛 서버처럼 실패한다(500 C004, 개선 후보 56번). 캐시는 지우지 않는다.
  // 가드는 사용자가 DB에 있는지 보지 않으므로, 두 쿠키를 만료시켜 이 브라우저의 로그인을 끝낸다.
  @ApiOperation({ summary: '계정 삭제' })
  @Delete('me/withdraw')
  @OkString()
  async withdraw(
    @CurrentUser() user: AccessClaims,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.users.withdraw(user.githubId);
    expireAuthCookies(res, this.config.get('COOKIE_DOMAIN', { infer: true }));
    return ResponseDto.of('삭제되었습니다');
  }

  // @Roles('PRE_REGISTER'): 가입 화면에서 막 로그인한 사용자만 부른다(옛 hasRole('PRE_REGISTER')). 저장하면 role이 PENDING이 되어 관리자의 승인을 기다린다.
  // 지금 토큰의 role은 옛 값이 되므로 액세스 쿠키를 만료시킨다. 프론트가 다음 요청에서 재발급을 받아 PENDING 토큰으로 바뀐다.
  @ApiOperation({ summary: '추가 정보 입력(회원가입용)' })
  @Roles('PRE_REGISTER')
  @Post('me/complete')
  @ApiBody({ type: UserProfileRequest })
  @OkOf(UserProfileResponse)
  async completeProfile(
    @CurrentUser() user: AccessClaims,
    @Body() body: UserProfileRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const fields = readProfileRequest(body, { emailRequired: false });
    const profile = await this.users.completeProfile(user.githubId, fields);
    expireAccessCookie(res, this.config.get('COOKIE_DOMAIN', { infer: true }));
    return ResponseDto.of('프로필이 성공적으로 완성되었습니다.', profile);
  }

  @ApiOperation({ summary: '유저 활동(내가 쓴 글/댓글/좋아요 개수) 조회' })
  @Get('me/activity')
  @OkOf(UserActivityResponse)
  async getActivitySummary(@CurrentUser() user: AccessClaims) {
    return ResponseDto.of(
      '유저 활동 정보 조회 성공',
      await this.users.getActivitySummary(user.githubId),
    );
  }

  // @Roles: 기본 허용(USER, ADMIN) 대신 이 목록으로 바꾼다. 가입을 끝내지 않은 사용자(PRE_REGISTER, PENDING)도 부른다(프론트가 role을 보고 화면을 정한다).
  // role은 가드가 토큰에서 꺼내 붙인 값이다. DB에서 바뀐 role은 재발급한 뒤에 보인다.
  @ApiOperation({ summary: '역할 조회' })
  @Roles('USER', 'PRE_REGISTER', 'PENDING', 'ADMIN')
  @Get('me/role')
  @OkString()
  getCurrentUserRole(@CurrentUser() user: AccessClaims) {
    return ResponseDto.of('역할 조회 성공', user.role);
  }

  // @Param: 경로의 :nickname 자리 값을 받는다. Nest가 URL 인코딩(한글 닉네임)을 풀어서 준다. 요청의 sort는 무시한다(옛 동작).
  @ApiOperation({ summary: '상대방 공개 프로필 조회' })
  @Public()
  @Get('public/profile/:nickname')
  @ApiPageable(PUBLIC_PROFILE_PAGE_SIZE)
  @OkOf(UserPublicProfileResponse)
  async getPublicProfileByNickname(
    @Param('nickname') nickname: string,
    @Query() query: Record<string, unknown>,
  ) {
    return ResponseDto.of(
      '공개 프로필 조회 성공',
      await this.users.getPublicProfileByNickname(
        nickname,
        parsePageable(query, PUBLIC_PROFILE_PAGE_SIZE),
      ),
    );
  }
}
