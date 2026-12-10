// class-transformer가 문자열을 숫자로 바꿀 때 Reflect 메타데이터(필드의 타입 정보)를 읽는다.
import 'reflect-metadata';
import { plainToInstance, Transform } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsBase64,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsUrl,
  Matches,
  Max,
  Min,
  Validate,
  type ValidationArguments,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
  ValidateIf,
  validateSync,
} from 'class-validator';

// 직접 만든 검사 규칙. 필드에 @Validate(MinDecodedBytes, [32])처럼 붙이면 validate가 true일 때 통과다.
// Base64로 풀었을 때의 바이트 수를 센다(글자 수로는 모자란다: 44자가 '=='로 끝나면 31바이트).
@ValidatorConstraint({ name: 'minDecodedBytes' })
class MinDecodedBytes implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments) {
    const [min] = args.constraints as [number];
    return (
      typeof value === 'string' && Buffer.from(value, 'base64').length >= min
    );
  }

  // 실패 메시지. 비밀값이 이 검증을 지나가므로 값은 넣지 않는다.
  defaultMessage(args: ValidationArguments) {
    return `${args.property}는 Base64로 풀었을 때 ${String(args.constraints[0])}바이트 이상이어야 합니다`;
  }
}

// 위 MinDecodedBytes의 짝이다. Base64로 풀었을 때 바이트 수가 정확히 같아야 한다. AES-256 키는 32바이트여야 하고,
// 더 긴 값을 잘라 쓰거나 해시로 줄여 쓰지 않는다(키가 어떻게 쓰이는지 한눈에 보이게 하려는 것이다).
@ValidatorConstraint({ name: 'exactDecodedBytes' })
class ExactDecodedBytes implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments) {
    const [bytes] = args.constraints as [number];
    return (
      typeof value === 'string' && Buffer.from(value, 'base64').length === bytes
    );
  }

  defaultMessage(args: ValidationArguments) {
    return `${args.property}는 Base64로 풀었을 때 정확히 ${String(args.constraints[0])}바이트여야 합니다`;
  }
}

// 이동 주소의 location 한 칸(서브도메인 이름)의 모양.
const LOCATION_LABEL = /^[a-z0-9-]+$/;

// "운영에서는 필수, 그 밖에서는 선택"인 필드에 붙인다. 필드 위의 이 한 줄이 아래 세 가지를 한꺼번에 적용한다.
// 1) .env에 `KEY=`만 적어 둔 빈 문자열은 "없는 값"으로 본다.
// 2) 운영(NODE_ENV=production)이거나 값이 있을 때만 이 필드의 검사를 실행한다. 개발에서 비워 두면 통과한다.
// 3) 검사를 실행하는데 값이 없으면 실패한다(운영에서 빠뜨린 경우).
// 값이 있으면 개발에서도 모양을 검사한다. 틀린 값은 부팅이 아니라 요청 때서야 터지기 때문이다.
// 데코레이터는 (대상 클래스, 필드 이름)을 받는 그냥 함수라서, 여러 개를 직접 불러 하나로 묶을 수 있다.
function RequiredInProduction(): PropertyDecorator {
  return (target, key) => {
    Transform(({ value }) => (value === '' ? undefined : value))(target, key);
    // ValidateIf: 조건이 참일 때만 이 필드의 나머지 검사를 실행한다. 조건 함수는 (객체 전체, 이 필드의 값)을 받는다.
    ValidateIf(
      (env: EnvironmentVariables, value: unknown) =>
        env.NODE_ENV === 'production' || value !== undefined,
    )(target, key);
    IsNotEmpty()(target, key);
  };
}

// 필드 위의 @IsInt, @Min 같은 데코레이터는 "이 필드는 이런 값이어야 한다"는 검사 규칙을 붙인다(zod 스키마와 비슷하다).
// 읽는 법: 필드 하나가 검사 목록 하나다. 위에서 아래로 붙은 규칙이 모두 맞아야 통과한다(@IsInt @Min(1) PORT = 정수이고 1 이상).
// 등호 뒤의 값은 환경변수가 없을 때 쓰는 기본값이다.
export class EnvironmentVariables {
  @IsIn(['development', 'test', 'production'])
  NODE_ENV: 'development' | 'test' | 'production' = 'development';

  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number = 3000;

  // API 명세의 servers 주소. 프론트 gen:api의 BASE_PATH가 여기서 나온다. 비워 두면 생략한다.
  @IsOptional()
  @Transform(({ value }) => (value === '' ? undefined : value))
  @IsUrl({ require_protocol: true, require_tld: false })
  OPENAPI_SERVER_URL?: string;

  // JWT 서명 키. jsonwebtoken은 HMAC 키 길이를 검사하지 않아서 여기가 유일한 방어선이다.
  // IsBase64는 글자 종류를, MinDecodedBytes는 푼 길이를 막는다(Buffer.from은 틀린 글자를 조용히 건너뛴다).
  @IsBase64()
  @Validate(MinDecodedBytes, [32])
  JWT_SECRET: string;

  // 토큰 수명(초). jsonwebtoken은 숫자는 초로, 숫자 문자열은 밀리초로 읽는다.
  // 환경변수는 문자열이라 아래 enableImplicitConversion이 숫자로 바꿔 준다.
  @IsInt()
  @Min(1)
  ACCESS_TOKEN_TTL_SECONDS: number = 3600;

  @IsInt()
  @Min(1)
  REFRESH_TOKEN_TTL_SECONDS: number = 2592000;

  // 쿠키의 Domain 속성(예: .gamza.xyz). 비우면 속성을 생략해서 요청한 호스트에만 붙는 쿠키가 된다(로컬 개발용).
  // 운영에서 빼먹으면 쿠키가 프론트 도메인과 공유되지 않아 로그인이 조용히 깨지므로, 운영에서는 필수로 막는다.
  @RequiredInProduction()
  @Matches(/^\.?[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*$/)
  COOKIE_DOMAIN?: string;

  // Redis 접속 정보. 기본값은 로컬 Compose(docker-compose.dev.yml)가 여는 주소다.
  // "localhost"가 아니라 IPv4 주소를 쓴다: Compose는 127.0.0.1에만 열어서, localhost가 ::1(IPv6)로 풀리면 거부당할 수 있다.
  @IsNotEmpty()
  REDIS_HOST: string = '127.0.0.1';

  @IsInt()
  @Min(1)
  @Max(65535)
  REDIS_PORT: number = 6379;

  // 비밀번호는 선택이다. 옛 서버도 비어 있으면 인증 없이 연결했다(CI의 Redis 서비스 컨테이너는 비밀번호가 없다).
  @IsOptional()
  @Transform(({ value }) => (value === '' ? undefined : value))
  REDIS_PASSWORD?: string;

  // MySQL 접속 주소(Prisma가 쓴다). 모양은 mysql://사용자:비밀번호@호스트:포트/DB이름이고 비밀번호가 들어 있다. 검증 메시지에 값을 싣지 않는다.
  // 운영에서는 필수이고, 그 밖에서는 비워 둘 수 있다(DB 없이도 서버가 뜬다).
  // 비밀번호에 @, :, / 같은 글자가 있으면 주소 안에서 %로 인코딩해야 한다(로컬 Compose의 비밀번호는 영문·숫자뿐이라 해당 없다).
  @RequiredInProduction()
  @Matches(/^mysql:\/\/\S+$/)
  DATABASE_URL?: string;

  // DB 서버 인증서를 확인할 인증기관 묶음(PEM) 파일의 경로(선택). 있으면 암호화에 더해 서버 인증서와 호스트 이름까지 확인한다.
  // 비워 두면 암호화만 하고 확인하지 않는다. 운영 DB(HeatWave)의 인증서에는 접속 주소가 없어서 호스트 이름 확인을 할 수 없고, 로컬 개발 DB는 자체 서명이다(docs/infra-plan.md I4).
  // 파일이 없거나 인증서가 아니면 서버가 시작할 때 멈춘다(prisma.service.ts).
  @IsOptional()
  @Transform(({ value }) => (value === '' ? undefined : value))
  DATABASE_SSL_CA_FILE?: string;

  // 이미지 저장소(S3). 버킷이 있으면 S3 어댑터를 쓰고, 없으면 "설정되지 않음"이라 이미지 올리기·바꾸기가 500이다(개발에서 비워 둘 수 있다).
  // 운영에서는 필수다. 버킷 이름 규칙(3~63자, 소문자·숫자·점·하이픈, 앞뒤는 소문자·숫자)을 그대로 검사한다: 이 값으로 이미지 주소를 만든다.
  // 자격 증명(AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY)은 SDK가 직접 읽는다. 서버의 역할로 받을 수도 있어서 여기서 필수로 두지 않는다.
  @RequiredInProduction()
  @Matches(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
  S3_BUCKET?: string;

  // 리전은 주소의 일부이고(https://버킷.s3.리전.amazonaws.com/) DB에 저장되는 이미지 주소와 맞아야 한다. 옛 버킷은 서울이다.
  @Matches(/^[a-z]{2}(-[a-z]+)+-\d+$/)
  S3_REGION: string = 'ap-northeast-2';

  // 진짜 AWS가 아닌 S3 호환 서버(운영의 OCI Object Storage, 로컬 S3Mock)의 주소. 비워 두면 진짜 AWS다. 있으면 주소에 버킷 이름이 경로로 들어간다.
  @IsOptional()
  @Transform(({ value }) => (value === '' ? undefined : value))
  @IsUrl({
    require_protocol: true,
    require_tld: false,
    protocols: ['http', 'https'],
  })
  S3_ENDPOINT?: string;

  // 이미지의 공개 주소 앞부분(선택). 있으면 DB에 저장하는 이미지 주소를 "<이 값>/<키>"로 만든다.
  // OCI Object Storage는 S3 호환 접속 주소(S3_ENDPOINT)로는 공개 읽기가 안 되고 https://objectstorage.<리전>.oraclecloud.com/n/<네임스페이스>/b/<버킷>/o 를 써야 한다.
  // 비워 두면 진짜 AWS 주소나 <S3_ENDPOINT>/<버킷>이다.
  @IsOptional()
  @Transform(({ value }) => (value === '' ? undefined : value))
  @IsUrl({
    require_protocol: true,
    require_tld: false,
    protocols: ['http', 'https'],
  })
  S3_PUBLIC_URL?: string;

  // GitHub 액세스 토큰을 DB에 저장할 때 쓰는 암호화 키(AES-256-GCM). 운영에서는 필수다. 개발에서 비워 두면 서버는 뜨지만 로그인 때 토큰 저장이 실패한다
  // (로그에 경고만 남고 로그인은 성공한다). 값이 있으면 개발에서도 모양을 검사한다. 비밀이라서 검증 메시지에 값을 싣지 않는다.
  @RequiredInProduction()
  @IsBase64()
  @Validate(ExactDecodedBytes, [32])
  GITHUB_TOKEN_ENCRYPTION_KEY?: string;

  // GitHub OAuth 앱 정보(로그인에 쓴다). 운영에서는 필수이고, 그 밖에서는 비워 두면 서버는 뜨지만 로그인 요청에서 막힌다
  // (OAuth 앱을 만들기 전에도 개발 서버를 띄울 수 있게 한다). GITHUB_CLIENT_SECRET은 비밀이다. 검증 메시지에 값을 싣지 않는다.
  @RequiredInProduction()
  GITHUB_CLIENT_ID?: string;

  @RequiredInProduction()
  GITHUB_CLIENT_SECRET?: string;

  // GitHub 앱에 등록한 콜백 전체 주소(예: http://localhost:3000/login/oauth2/code/github). 코드를 토큰으로 바꿀 때도 같은 값을 보낸다.
  @RequiredInProduction()
  @IsUrl({
    require_protocol: true,
    require_tld: false,
    protocols: ['http', 'https'],
  })
  GITHUB_REDIRECT_URI?: string;

  // Gemini API 키(챗봇). 옛 서버는 키가 비면 뜨지도 않았다. 운영에서는 필수이고, 개발에서 비워 두면 서버는 뜨지만 챗봇 요청이 500이다.
  // 비밀이라서 검증 메시지에 값을 싣지 않는다(IsNotEmpty의 메시지는 필드 이름만 담는다).
  @RequiredInProduction()
  GEMINI_API_KEY?: string;

  // 챗봇이 쓰는 Gemini 모델 이름. 옛 설정(gemini.api.model)은 gemini-2.5-flash였지만, 2026-12-03에 AI Studio의 무료 등급 한도 표에 그 모델이 없어서
  // 같은 Flash 계열 가운데 무료 이용량이 가장 많은 gemini-3.5-flash-lite를 기본값으로 둔다(docs/m7-chatbot-plan.md 6절).
  // 옛 Spring도 환경변수로 덮어쓸 수 있었다. Google이 모델을 내리면 코드를 고치지 않고 이 값만 바꾼다.
  @IsNotEmpty()
  GEMINI_MODEL: string = 'gemini-3.5-flash-lite';

  // 챗봇 응답을 Redis에 저장해 두는 시간(초). 0이면 저장하지 않는다. 기본값은 옛 설정(gamza.chatbot.cache-ttl-seconds)의 0이다.
  @IsInt()
  @Min(0)
  CHATBOT_CACHE_TTL_SECONDS: number = 0;

  // 로그인이 끝난 뒤 프론트로 돌려보내는 주소 규칙(옛 GithubLoginProperties). 주소는 https://{location}.{접미사}이고,
  // location은 콜백 요청의 쿼리 값을 허용 목록으로 걸러 쓴다(아무 주소로나 보내는 취약점을 막는다). 기본값은 새 프론트(blog.gamza.xyz)다.
  // 정규식이 값을 소문자 영문·숫자·하이픈으로 제한해서, 주소를 만들 때 따로 걸러 낼 필요가 없다.
  @Matches(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/)
  OAUTH_REDIRECT_DOMAIN_SUFFIX: string = 'gamza.xyz';

  @Matches(LOCATION_LABEL)
  OAUTH_DEFAULT_LOCATION: string = 'blog';

  // 쉼표로 구분한 목록(예: blog,dev). 문자열을 배열로 바꾼다. 비어 있으면 어떤 location도 못 쓰므로 막는다.
  @Transform(({ value }) =>
    typeof value === 'string'
      ? value
          .split(',')
          .map((label) => label.trim())
          .filter((label) => label !== '')
      : value,
  )
  @IsArray()
  @ArrayNotEmpty()
  @Matches(LOCATION_LABEL, { each: true })
  OAUTH_ALLOWED_LOCATIONS: string[] = ['blog'];
}

// 부팅 때 한 번 실행된다(ConfigModule이 부른다). 환경변수 객체를 EnvironmentVariables로 바꿔 규칙대로 검사하고,
// 어긋나면 서버를 띄우지 않는다. 오류 메시지에는 값을 넣지 않는다.
export function validateEnv(
  config: Record<string, unknown>,
): EnvironmentVariables {
  // enableImplicitConversion: 필드 타입(number 등)에 맞춰 문자열을 자동으로 바꾼다.
  const env = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });
  const errors = validateSync(env);
  if (errors.length > 0) {
    const reasons = errors.flatMap((e) => Object.values(e.constraints ?? {}));
    throw new Error(`환경변수가 올바르지 않습니다: ${reasons.join(', ')}`);
  }
  return env;
}
