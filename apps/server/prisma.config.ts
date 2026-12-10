import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

// prisma 명령(db pull, migrate 등)의 설정 파일이다. 서버 코드가 아니라 CLI가 읽는다(vite.config.ts가 빌드 도구의 설정인 것과 같다).
// Prisma 7 CLI는 .env를 읽지 않으므로 Node 내장 loadEnvFile로 읽는다. 이미 설정된 환경변수는 덮어쓰지 않는다(CI는 .env 없이 환경변수로 준다).
// 명령은 apps/server에서 실행한다(yarn workspace @gamza/server prisma ...). .env는 거기 있다.
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

const url = process.env.DATABASE_URL;
const caFile = process.env.DATABASE_SSL_CA_FILE;

// 명령줄 도구는 서버와 따로 접속하고, 이 옵션이 없으면 암호화하지 않는다. 서버(prisma.service.ts)와 같게 맞춘다.
// 인증기관 묶음이 있으면 그것으로 서버 인증서를 확인하고(sslaccept=strict), 없으면 "암호화하되 인증서는 확인하지 않음"이다.
// 서버가 ?옵션이 있는 주소를 거절하므로 옵션은 여기서만 ?로 이어 붙인다.
// 경로를 %로 인코딩하면 Prisma가 파일을 읽지 못하고 확인이 조용히 꺼진다(다른 CA의 서버에도 접속된다, 시험으로 확인). 그래서 인코딩하지 않고, 인코딩이 필요한 글자는 막는다.
if (caFile && !/^[\w./-]+$/.test(caFile)) {
  throw new Error(
    'DATABASE_SSL_CA_FILE 경로에는 영문, 숫자, _ . / - 만 쓸 수 있습니다.',
  );
}
const tlsOptions = caFile
  ? `sslcert=${caFile}&sslaccept=strict`
  : 'sslaccept=accept_invalid_certs';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  // 접속 주소는 스키마 파일이 아니라 여기에 둔다(Prisma 7). 주소가 없어도 클라이언트 생성(generate)은 된다(DB에 붙지 않는다).
  // 그래서 yarn install의 postinstall이 .env 없는 새 클론이나 CI에서도 통과한다. DB가 필요한 명령(db pull, migrate)은 주소가 없으면 Prisma가 멈춘다.
  datasource: url ? { url: `${url}?${tlsOptions}` } : undefined,
});
