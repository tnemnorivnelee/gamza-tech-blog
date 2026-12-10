import { readFileSync } from 'node:fs';
import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { PrismaClient } from './generated/client.js';

// 인증기관 묶음(PEM) 파일을 읽는다. 없거나 폴더이거나 인증서가 아니면 서버가 시작할 때 바로 멈춘다(DB에 붙을 때 가서야 알게 되는 것보다 낫다).
// Compose는 연결할 파일이 없으면 같은 이름의 폴더를 만들어서, 그 경우를 오류 메시지에 적어 둔다.
function readCaFile(path: string): string {
  let pem: string;
  try {
    pem = readFileSync(path, 'utf8');
  } catch {
    throw new Error(
      `DATABASE_SSL_CA_FILE(${path})을 읽을 수 없습니다. 파일이 있는지 확인하세요(Compose는 없는 파일을 연결하면 같은 이름의 폴더를 만듭니다).`,
    );
  }
  if (!pem.includes('-----BEGIN CERTIFICATE-----')) {
    throw new Error(
      `DATABASE_SSL_CA_FILE(${path})이 인증서(PEM) 모양이 아닙니다.`,
    );
  }
  return pem;
}

// 접속 주소를 드라이버 설정 객체로 바꾼다. 주소 문자열로는 "암호화하되 인증서는 확인하지 않음"을 적을 수 없어서 객체가 필요하다.
// 암호화 없이 접속하면 DB가 재시작한 뒤의 첫 로그인이 실패한다(MySQL 기본 인증 caching_sha2_password).
// caFile이 있으면 그 인증기관 묶음으로 서버 인증서와 호스트 이름까지 확인한다(주소의 호스트가 인증서에 적혀 있어야 한다).
// shortcut: caFile이 없으면 서버 인증서를 확인하지 않는다. 운영 DB(HeatWave)는 인증서에 접속 주소가 없어 이 방식이고 사설 서브넷에만 있어 받아들인다.
// HeatWave에 직접 만든 인증서를 넣으면(BYOC) caFile로 확인을 켠다(docs/infra-plan.md I4).
export function toDatabaseConfig(databaseUrl: string, caFile?: string) {
  // try 밖에서 만든다. 아래 catch는 주소 오류를 알리는 용도라서, 파일 오류가 주소 오류로 둔갑하면 안 된다.
  const ssl = caFile
    ? { ca: readCaFile(caFile), rejectUnauthorized: true }
    : { rejectUnauthorized: false };
  try {
    const url = new URL(databaseUrl);
    const database = decodeURIComponent(url.pathname.slice(1));
    // ?옵션은 객체로 옮기지 않는다(형 변환이 빠져 글자 "false"가 참이 된다). 조용히 사라지지 않게 거절한다.
    if (!database || url.search) throw new Error('unsupported');
    return {
      // IPv6 주소의 대괄호는 벗겨서 넘긴다.
      host: url.hostname.replace(/^\[|\]$/g, ''),
      port: Number(url.port || 3306),
      // new URL은 %로 인코딩한 값을 풀지 않고 돌려준다(비밀번호의 @, :, / 등).
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database,
      ssl,
    };
  } catch {
    // 원래 오류를 붙이지 않는다. new URL의 오류 객체에는 비밀번호가 든 주소가 그대로 담긴다.
    throw new Error(
      'DATABASE_URL을 해석할 수 없습니다. 모양은 mysql://사용자:비밀번호@호스트:포트/DB이름 입니다(?옵션 없이, 비밀번호의 특수문자는 %로 인코딩).',
    );
  }
}

// DB 연결 하나를 들고 있는 부품이다(옛 JPA의 EntityManager에 해당한다). 쿼리 메서드(user.findUnique 등)는 부모 PrismaClient가 준다.
// 이 클래스는 연결만 맡는다. 어떤 테이블을 어떻게 읽을지는 쓰는 쪽(*.repository.ts)이 정한다.
// @Injectable: Nest가 생성자에 필요한 부품(ConfigService)을 찾아 넣어 주는 대상이라는 표시다.
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(config: ConfigService<EnvironmentVariables, true>) {
    // 어댑터는 MySQL에 실제로 말을 거는 드라이버다. 연결은 첫 쿼리를 보낼 때 열려서, 부품을 만들기만 하는 시험은 DB 없이도 끝난다.
    // DATABASE_URL은 개발에서 비워 둘 수 있다. 빈 문자열을 넘기면 서버는 뜨고, 첫 쿼리에서 어댑터가 "연결 주소 형식" 오류로 막는다
    // (undefined를 그대로 넘기면 생성자가 알아보기 어려운 TypeError로 죽는다).
    // shortcut: 연결 풀 설정(대기 시간, 최대 연결 수)은 어댑터 기본값이다. 옛 서버는 HikariCP 기본값으로 연결 대기 10초, 유휴 10분, 최대 수명 약 28분을 뒀다.
    // 닿지 않는 DB에는 첫 요청이 약 20초 뒤에 실패한다. 운영 DB(HeatWave)에서 필요해지면 toDatabaseConfig의 객체에 acquireTimeout 등을 넣어 맞춘다.
    const url = config.get('DATABASE_URL', { infer: true });
    const caFile = config.get('DATABASE_SSL_CA_FILE', { infer: true });
    super({
      adapter: new PrismaMariaDb(url ? toDatabaseConfig(url, caFile) : ''),
    });
  }

  // 앱이 닫힐 때(app.close) Nest가 부르는 종료 훅이다. 연결 풀은 스스로 닫히지 않아서 여기서 닫는다.
  async onModuleDestroy() {
    await this.$disconnect();
  }
}
