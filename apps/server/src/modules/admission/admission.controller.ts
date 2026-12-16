import { Body, Controller, Post } from '@nestjs/common';
import { ApiBody, ApiOperation } from '@nestjs/swagger';
import { ResponseDto } from '../../common/dto/response.dto.js';
import { OkOf } from '../../common/swagger/api-decorators.js';
import { Public } from '../auth/access.decorator.js';
import {
  LookupRequest,
  validateLookupRequest,
} from './dto/lookup-request.dto.js';
import { LookupResponse } from './dto/lookup-response.dto.js';
import { AdmissionService } from './admission.service.js';

// @Controller: 이 클래스의 메서드들이 /api/admissions 아래 라우트가 된다(옛 주소에 v1이 없다).
// 관리자 API 4개(getAll, create, update, delete)는 옮기지 않았다.
@Controller('api/admissions')
export class AdmissionController {
  constructor(private readonly admissions: AdmissionService) {}

  // 조회지만 개인정보(이름, 전화번호)를 주소에 남기지 않으려고 POST다(옛 설계). 공개라서 토큰을 검사하지 않는다.
  // shortcut: 요청 횟수 제한이 없어 전화번호를 바꿔 가며 넣어 보는 시도를 막지 않는다(옛 동작). 공개 기간에 문제가 되면 제한을 더한다.
  @ApiOperation({ summary: '합격/불합격 조회 (공개 POST)' })
  @Public()
  @Post('lookup')
  @ApiBody({ type: LookupRequest })
  @OkOf(LookupResponse)
  async lookup(@Body() body: unknown) {
    const result = await this.admissions.lookup(validateLookupRequest(body));
    return ResponseDto.of('합격/불합격 조회 성공', result);
  }
}
