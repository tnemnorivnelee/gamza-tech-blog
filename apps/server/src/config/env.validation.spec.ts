import { validateEnv } from './env.validation.js';

// 테스트용 가짜 키. 값을 파일에 적지 않고 계산한다.
const SECRET = Buffer.alloc(32, 'a').toString('base64');
const base = { JWT_SECRET: SECRET };
// 운영에서는 GitHub OAuth 앱 정보도 필수다. 시험용 가짜 값이고, 비밀값은 파일에 적지 않고 계산한다.
const github = {
  GITHUB_CLIENT_ID: 'test-client-id',
  GITHUB_CLIENT_SECRET: Buffer.alloc(8, 's').toString('hex'),
  GITHUB_REDIRECT_URI: 'http://localhost:3000/login/oauth2/code/github',
  // 토큰 암호화 키(32바이트). 시험용 가짜 값이고, 파일에 적지 않고 계산한다.
  GITHUB_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 'k').toString('base64'),
};
// 운영에서는 DB 주소도 필수다. 시험용 가짜 값이고, 비밀번호는 파일에 적지 않고 계산한다.
const DB_PASSWORD = Buffer.alloc(8, 'd').toString('hex');
const database = {
  DATABASE_URL: `mysql://gamza:${DB_PASSWORD}@127.0.0.1:3306/gamza`,
};
// 운영에서는 이미지 저장소(S3) 버킷도 필수다. 자격 증명은 SDK가 직접 읽어서 여기 없다.
const storage = { S3_BUCKET: 'gamza-dev-images' };
// 운영에서는 Gemini API 키도 필수다. 시험용 가짜 값이고, 파일에 적지 않고 계산한다.
const gemini = { GEMINI_API_KEY: Buffer.alloc(8, 'g').toString('hex') };

describe('validateEnv', () => {
  it('값이 없으면 기본값을 쓴다', () => {
    expect(validateEnv(base)).toMatchObject({
      NODE_ENV: 'development',
      PORT: 3000,
      ACCESS_TOKEN_TTL_SECONDS: 3600,
      REFRESH_TOKEN_TTL_SECONDS: 2592000,
    });
  });

  it('문자열 PORT를 숫자로 바꾼다', () => {
    expect(validateEnv({ ...base, PORT: '8080' }).PORT).toBe(8080);
  });

  // jsonwebtoken은 숫자 문자열을 밀리초로 읽는다("3600"은 3.6초). 숫자로 바뀌어야 한다.
  it('토큰 수명 문자열을 숫자로 바꾼다', () => {
    const env = validateEnv({
      ...base,
      ACCESS_TOKEN_TTL_SECONDS: '7200',
      REFRESH_TOKEN_TTL_SECONDS: '86400',
    });
    expect(env.ACCESS_TOKEN_TTL_SECONDS).toBe(7200);
    expect(env.REFRESH_TOKEN_TTL_SECONDS).toBe(86400);
  });

  it('OPENAPI_SERVER_URL은 비워 두거나 URL이어야 한다', () => {
    expect(
      validateEnv({ ...base, OPENAPI_SERVER_URL: '' }).OPENAPI_SERVER_URL,
    ).toBeUndefined();
    expect(
      validateEnv({ ...base, OPENAPI_SERVER_URL: 'https://api.example.com' })
        .OPENAPI_SERVER_URL,
    ).toBe('https://api.example.com');
  });

  it('JWT_SECRET은 풀었을 때 32바이트 이상이면 통과한다', () => {
    const longer = Buffer.alloc(48, 'b').toString('base64');
    expect(validateEnv({ JWT_SECRET: longer }).JWT_SECRET).toBe(longer);
  });

  it.each([
    { PORT: 'abc' },
    { PORT: '70000' },
    { PORT: '' },
    { NODE_ENV: 'staging' },
    { OPENAPI_SERVER_URL: 'not a url' },
    { OPENAPI_SERVER_URL: 'api.example.com' },
    { ACCESS_TOKEN_TTL_SECONDS: '0' },
    { ACCESS_TOKEN_TTL_SECONDS: 'abc' },
    { REFRESH_TOKEN_TTL_SECONDS: '3600.5' },
  ])('잘못된 값이면 던진다 %o', (config) => {
    expect(() => validateEnv({ ...base, ...config })).toThrow(
      '환경변수가 올바르지 않습니다',
    );
  });

  it.each([
    ['없음', undefined],
    ['빈 문자열', ''],
    ['Base64가 아님', 'not base64 !!'],
    ['16바이트', Buffer.alloc(16, 'a').toString('base64')],
    // 44자이고 '=='로 끝나서 글자 수만 세면 통과하지만 31바이트다.
    ['31바이트', Buffer.alloc(31, 'a').toString('base64')],
  ])('JWT_SECRET이 %s이면 던진다', (_name, secret) => {
    expect(() => validateEnv({ JWT_SECRET: secret })).toThrow(
      '환경변수가 올바르지 않습니다',
    );
  });

  describe('COOKIE_DOMAIN', () => {
    it('개발에서는 비워 둬도 된다(Domain 속성을 생략한다)', () => {
      expect(validateEnv(base).COOKIE_DOMAIN).toBeUndefined();
      expect(
        validateEnv({ ...base, COOKIE_DOMAIN: '' }).COOKIE_DOMAIN,
      ).toBeUndefined();
    });

    it.each(['.gamza.xyz', 'gamza.xyz', 'localhost'])(
      '도메인 모양이면 통과한다 %s',
      (domain) => {
        expect(
          validateEnv({ ...base, COOKIE_DOMAIN: domain }).COOKIE_DOMAIN,
        ).toBe(domain);
      },
    );

    it('운영에서는 필수다. 없거나 비어 있으면 던진다', () => {
      const prod = {
        ...base,
        ...github,
        ...database,
        ...storage,
        ...gemini,
        NODE_ENV: 'production',
      };
      expect(() => validateEnv(prod)).toThrow('COOKIE_DOMAIN');
      expect(() => validateEnv({ ...prod, COOKIE_DOMAIN: '' })).toThrow(
        'COOKIE_DOMAIN',
      );
      expect(
        validateEnv({ ...prod, COOKIE_DOMAIN: '.gamza.xyz' }).COOKIE_DOMAIN,
      ).toBe('.gamza.xyz');
    });

    // 틀린 값은 부팅이 아니라 요청마다 쿠키를 만들 때 터지므로 값이 있으면 개발에서도 막는다.
    it.each(['gamza xyz', 'gamza.xyz;Path=/', 'https://gamza.xyz', 'a..b'])(
      '도메인 모양이 아니면 던진다 %s',
      (domain) => {
        expect(() => validateEnv({ ...base, COOKIE_DOMAIN: domain })).toThrow(
          'COOKIE_DOMAIN',
        );
      },
    );
  });

  describe('REDIS_*', () => {
    // 로컬 Compose는 127.0.0.1(IPv4)에만 연다. 기본값이 localhost면 ::1로 풀려 거부당할 수 있다.
    it('없으면 로컬 Compose 주소를 쓰고, 비밀번호는 비어 있다', () => {
      expect(validateEnv(base)).toMatchObject({
        REDIS_HOST: '127.0.0.1',
        REDIS_PORT: 6379,
      });
      expect(validateEnv(base).REDIS_PASSWORD).toBeUndefined();
    });

    it('값을 주면 쓴다. 포트 문자열은 숫자로 바뀌고 빈 비밀번호는 없는 것이다', () => {
      const password = Buffer.alloc(8, 'p').toString('hex'); // 시험용 가짜 값. 파일에 적지 않고 계산한다.
      const env = validateEnv({
        ...base,
        REDIS_HOST: 'redis.internal',
        REDIS_PORT: '6380',
        REDIS_PASSWORD: password,
      });
      expect(env).toMatchObject({
        REDIS_HOST: 'redis.internal',
        REDIS_PORT: 6380,
        REDIS_PASSWORD: password,
      });
      expect(
        validateEnv({ ...base, REDIS_PASSWORD: '' }).REDIS_PASSWORD,
      ).toBeUndefined();
    });

    it.each([
      { REDIS_HOST: '' },
      { REDIS_PORT: 'abc' },
      { REDIS_PORT: '0' },
      { REDIS_PORT: '70000' },
    ])('잘못된 값이면 던진다 %o', (config) => {
      expect(() => validateEnv({ ...base, ...config })).toThrow(
        '환경변수가 올바르지 않습니다',
      );
    });
  });

  describe('DATABASE_SSL_CA_FILE', () => {
    it('개발에서는 비워 둬도 된다', () => {
      expect(validateEnv(base).DATABASE_SSL_CA_FILE).toBeUndefined();
      expect(
        validateEnv({ ...base, DATABASE_SSL_CA_FILE: '' }).DATABASE_SSL_CA_FILE,
      ).toBeUndefined();
    });

    it('값이 있으면 그대로 넘긴다', () => {
      expect(
        validateEnv({ ...base, DATABASE_SSL_CA_FILE: '/certs/rds-ca.pem' })
          .DATABASE_SSL_CA_FILE,
      ).toBe('/certs/rds-ca.pem');
    });

    // 운영 DB(HeatWave)는 인증서를 확인하지 않고 암호화만 한다(인증서에 접속 주소가 없다). 운영에서도 없어도 된다.
    it('운영에서도 비워 둘 수 있다', () => {
      const prod = {
        ...base,
        ...github,
        ...storage,
        ...gemini,
        ...database,
        NODE_ENV: 'production',
        COOKIE_DOMAIN: '.gamza.xyz',
      };
      expect(validateEnv(prod).DATABASE_SSL_CA_FILE).toBeUndefined();
    });
  });

  describe('DATABASE_URL', () => {
    it('개발에서는 비워 둬도 된다', () => {
      expect(validateEnv(base).DATABASE_URL).toBeUndefined();
      expect(
        validateEnv({ ...base, DATABASE_URL: '' }).DATABASE_URL,
      ).toBeUndefined();
    });

    it('mysql:// 주소면 통과한다', () => {
      expect(validateEnv({ ...base, ...database }).DATABASE_URL).toBe(
        database.DATABASE_URL,
      );
    });

    // 운영에서 빼먹으면 DB를 쓰는 요청에서야 깨진다. 부팅 때 막는다.
    it('운영에서는 필수다. 없거나 비어 있으면 던진다', () => {
      const prod = {
        ...base,
        ...github,
        ...storage,
        ...gemini,
        NODE_ENV: 'production',
        COOKIE_DOMAIN: '.gamza.xyz',
      };
      expect(() => validateEnv(prod)).toThrow('DATABASE_URL');
      expect(() => validateEnv({ ...prod, DATABASE_URL: '' })).toThrow(
        'DATABASE_URL',
      );
      expect(validateEnv({ ...prod, ...database }).DATABASE_URL).toBe(
        database.DATABASE_URL,
      );
    });

    // 다른 DB 주소를 넣으면 prisma 명령이 엉뚱한 곳에 붙으므로 값이 있으면 개발에서도 막는다.
    it.each([
      'not a url',
      'postgres://user@127.0.0.1:5432/db',
      'mysql://',
      'mysql:// 127.0.0.1/db',
      'xmysql://127.0.0.1/db',
    ])('mysql:// 주소가 아니면 던진다 %s', (url) => {
      expect(() => validateEnv({ ...base, DATABASE_URL: url })).toThrow(
        'DATABASE_URL',
      );
    });

    it('오류 메시지에 비밀번호를 싣지 않는다', () => {
      let message = '';
      try {
        validateEnv({
          ...base,
          DATABASE_URL: `postgres://gamza:${DB_PASSWORD}@127.0.0.1:5432/gamza`,
        });
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toContain('DATABASE_URL');
      expect(message).not.toContain(DB_PASSWORD);
    });
  });

  describe('GITHUB_*', () => {
    it('개발에서는 비워 둬도 된다(OAuth 앱 없이도 서버가 뜬다)', () => {
      const env = validateEnv(base);
      expect(env.GITHUB_CLIENT_ID).toBeUndefined();
      expect(env.GITHUB_CLIENT_SECRET).toBeUndefined();
      expect(env.GITHUB_REDIRECT_URI).toBeUndefined();
      expect(
        validateEnv({
          ...base,
          GITHUB_CLIENT_ID: '',
          GITHUB_CLIENT_SECRET: '',
          GITHUB_REDIRECT_URI: '',
        }).GITHUB_CLIENT_ID,
      ).toBeUndefined();
    });

    it('값을 주면 쓴다', () => {
      expect(validateEnv({ ...base, ...github })).toMatchObject(github);
    });

    // 운영에서 빼먹으면 로그인이 요청 때서야 깨진다. 이름마다 따로 막히는지 본다.
    it.each([
      'GITHUB_CLIENT_ID',
      'GITHUB_CLIENT_SECRET',
      'GITHUB_REDIRECT_URI',
    ])('운영에서는 필수다. %s가 없거나 비어 있으면 던진다', (name) => {
      const prod = {
        ...base,
        ...github,
        ...database,
        ...storage,
        ...gemini,
        NODE_ENV: 'production',
      };
      const { [name]: _removed, ...without } = prod as Record<string, string>;
      expect(() =>
        validateEnv({ ...without, COOKIE_DOMAIN: '.gamza.xyz' }),
      ).toThrow(name);
      expect(() =>
        validateEnv({ ...without, [name]: '', COOKIE_DOMAIN: '.gamza.xyz' }),
      ).toThrow(name);
    });

    it('운영에서 모두 있으면 통과한다', () => {
      const env = validateEnv({
        ...base,
        ...github,
        ...database,
        ...storage,
        ...gemini,
        NODE_ENV: 'production',
        COOKIE_DOMAIN: '.gamza.xyz',
      });
      expect(env).toMatchObject(github);
    });

    // 틀린 콜백 주소는 로그인 때서야 GitHub가 거부하므로 값이 있으면 개발에서도 막는다.
    it.each(['not a url', 'localhost:3000/callback', 'ftp://example.com/cb'])(
      'GITHUB_REDIRECT_URI가 http(s) 주소가 아니면 던진다 %s',
      (uri) => {
        expect(() =>
          validateEnv({ ...base, GITHUB_REDIRECT_URI: uri }),
        ).toThrow('GITHUB_REDIRECT_URI');
      },
    );

    it('오류 메시지에 비밀값을 싣지 않는다', () => {
      let message = '';
      try {
        validateEnv({
          ...base,
          ...github,
          GITHUB_REDIRECT_URI: 'not a url',
        });
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toContain('GITHUB_REDIRECT_URI');
      expect(message).not.toContain(github.GITHUB_CLIENT_SECRET);
    });
  });

  describe('OAUTH_* (로그인 뒤 이동 주소)', () => {
    it('없으면 새 프론트(blog.gamza.xyz) 기본값을 쓴다', () => {
      expect(validateEnv(base)).toMatchObject({
        OAUTH_REDIRECT_DOMAIN_SUFFIX: 'gamza.xyz',
        OAUTH_DEFAULT_LOCATION: 'blog',
        OAUTH_ALLOWED_LOCATIONS: ['blog'],
      });
    });

    it('허용 목록은 쉼표로 구분한 문자열을 배열로 바꾼다(공백과 빈 칸은 버린다)', () => {
      const env = validateEnv({
        ...base,
        OAUTH_REDIRECT_DOMAIN_SUFFIX: 'example.org',
        OAUTH_DEFAULT_LOCATION: 'app',
        OAUTH_ALLOWED_LOCATIONS: ' app, dev ,,preview ',
      });
      expect(env).toMatchObject({
        OAUTH_REDIRECT_DOMAIN_SUFFIX: 'example.org',
        OAUTH_DEFAULT_LOCATION: 'app',
        OAUTH_ALLOWED_LOCATIONS: ['app', 'dev', 'preview'],
      });
    });

    // 정규식이 막아야 주소를 만들 때 아무 값이나 끼어들지 못한다(https://{location}.{접미사}).
    it.each([
      { OAUTH_ALLOWED_LOCATIONS: '' },
      { OAUTH_ALLOWED_LOCATIONS: ',' },
      { OAUTH_ALLOWED_LOCATIONS: 'blog,Dev' },
      { OAUTH_ALLOWED_LOCATIONS: 'blog,evil.com' },
      { OAUTH_ALLOWED_LOCATIONS: 'blog,a/b' },
      { OAUTH_DEFAULT_LOCATION: '' },
      { OAUTH_DEFAULT_LOCATION: 'Blog' },
      { OAUTH_DEFAULT_LOCATION: 'a.b' },
      { OAUTH_REDIRECT_DOMAIN_SUFFIX: '' },
      { OAUTH_REDIRECT_DOMAIN_SUFFIX: 'localhost' },
      { OAUTH_REDIRECT_DOMAIN_SUFFIX: 'gamza.xyz/path' },
      { OAUTH_REDIRECT_DOMAIN_SUFFIX: 'gamza.xyz@evil.com' },
    ])('모양이 틀리면 던진다 %o', (config) => {
      expect(() => validateEnv({ ...base, ...config })).toThrow(
        '환경변수가 올바르지 않습니다',
      );
    });
  });

  describe('GitHub 토큰 암호화 키', () => {
    const key = (bytes: number) => Buffer.alloc(bytes, 'k').toString('base64');

    it('개발에서는 비워 둘 수 있다', () => {
      expect(validateEnv(base).GITHUB_TOKEN_ENCRYPTION_KEY).toBeUndefined();
      expect(
        validateEnv({ ...base, GITHUB_TOKEN_ENCRYPTION_KEY: '' })
          .GITHUB_TOKEN_ENCRYPTION_KEY,
      ).toBeUndefined();
    });

    it('Base64로 풀어서 정확히 32바이트면 통과한다', () => {
      expect(
        validateEnv({ ...base, GITHUB_TOKEN_ENCRYPTION_KEY: key(32) })
          .GITHUB_TOKEN_ENCRYPTION_KEY,
      ).toBe(key(32));
    });

    // "이상"이 아니라 "정확히"다. 긴 키를 잘라 쓰거나 해시로 줄이지 않는다. 값이 있으면 개발에서도 막는다.
    it.each([1, 16, 31, 33, 64])('%d바이트면 던진다', (bytes) => {
      expect(() =>
        validateEnv({ ...base, GITHUB_TOKEN_ENCRYPTION_KEY: key(bytes) }),
      ).toThrow('GITHUB_TOKEN_ENCRYPTION_KEY');
    });

    // 뒤의 !는 Base64 글자가 아니다. Buffer.from은 틀린 글자를 조용히 건너뛰어서 풀면 32바이트가 되므로, 길이 검사만으로는 못 거른다.
    it.each(['not base64!!', `${'A'.repeat(43)}!`])(
      'Base64가 아니면 던진다 (%s)',
      (value) => {
        expect(() =>
          validateEnv({ ...base, GITHUB_TOKEN_ENCRYPTION_KEY: value }),
        ).toThrow('GITHUB_TOKEN_ENCRYPTION_KEY');
      },
    );

    // 운영에서 빼먹으면 로그인 때 토큰 저장이 조용히 실패해 글 쓰기가 막힌다. 부팅 때 막는다.
    it('운영에서는 필수다. 없거나 비어 있으면 던진다', () => {
      const { GITHUB_TOKEN_ENCRYPTION_KEY: _removed, ...githubWithoutKey } =
        github;
      const prod = {
        ...base,
        ...githubWithoutKey,
        ...database,
        ...storage,
        ...gemini,
        NODE_ENV: 'production',
        COOKIE_DOMAIN: '.gamza.xyz',
      };
      expect(() => validateEnv(prod)).toThrow('GITHUB_TOKEN_ENCRYPTION_KEY');
      expect(() =>
        validateEnv({ ...prod, GITHUB_TOKEN_ENCRYPTION_KEY: '' }),
      ).toThrow('GITHUB_TOKEN_ENCRYPTION_KEY');
      expect(
        validateEnv({ ...prod, GITHUB_TOKEN_ENCRYPTION_KEY: key(32) })
          .GITHUB_TOKEN_ENCRYPTION_KEY,
      ).toBe(key(32));
    });

    it('오류 메시지에 키 값을 싣지 않는다', () => {
      const wrong = key(16);
      let message = '';
      try {
        validateEnv({ ...base, GITHUB_TOKEN_ENCRYPTION_KEY: wrong });
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toContain('GITHUB_TOKEN_ENCRYPTION_KEY');
      expect(message).not.toContain(wrong);
    });
  });

  describe('이미지 저장소(S3)', () => {
    it('개발에서는 비워 둘 수 있고 리전 기본값은 옛 버킷의 서울이다', () => {
      const env = validateEnv(base);
      expect(env.S3_BUCKET).toBeUndefined();
      expect(env.S3_ENDPOINT).toBeUndefined();
      expect(env.S3_REGION).toBe('ap-northeast-2');
    });

    // .env.example이 `S3_BUCKET=`처럼 빈 값으로 이름만 적어 두므로, 빈 문자열은 없는 값이어야 한다.
    it('빈 문자열은 없는 값으로 본다', () => {
      const env = validateEnv({ ...base, S3_BUCKET: '', S3_ENDPOINT: '' });
      expect(env.S3_BUCKET).toBeUndefined();
      expect(env.S3_ENDPOINT).toBeUndefined();
    });

    // 운영에서 빼먹으면 이미지를 올리는 요청에서야 500이 난다. 부팅 때 막는다.
    it('운영에서는 S3_BUCKET이 필수다. 없거나 비어 있으면 던진다', () => {
      const prod = {
        ...base,
        ...github,
        ...database,
        ...gemini,
        NODE_ENV: 'production',
        COOKIE_DOMAIN: '.gamza.xyz',
      };
      expect(() => validateEnv(prod)).toThrow('S3_BUCKET');
      expect(() => validateEnv({ ...prod, S3_BUCKET: '' })).toThrow(
        'S3_BUCKET',
      );
      expect(validateEnv({ ...prod, ...storage }).S3_BUCKET).toBe(
        storage.S3_BUCKET,
      );
    });

    // S3 버킷 이름 규칙: 3~63자, 소문자·숫자·점·하이픈, 앞뒤는 소문자·숫자. 이 값으로 이미지 주소를 만든다.
    it.each([
      'example-bucket',
      'gamza-dev-images',
      'a.b.c',
      'abc',
      'a'.repeat(63),
    ])('버킷 이름 모양이 맞으면 통과한다 %s', (bucket) => {
      expect(validateEnv({ ...base, S3_BUCKET: bucket }).S3_BUCKET).toBe(
        bucket,
      );
    });

    it.each([
      'ab',
      'a'.repeat(64),
      'Upper-Case',
      'under_score',
      '-leading',
      'trailing-',
      'has/slash',
      'has space',
    ])('버킷 이름 모양이 틀리면 던진다 %s', (bucket) => {
      expect(() => validateEnv({ ...base, S3_BUCKET: bucket })).toThrow(
        'S3_BUCKET',
      );
    });

    it.each(['ap-northeast-2', 'us-east-1', 'us-gov-west-1'])(
      '리전 모양이 맞으면 통과한다 %s',
      (region) => {
        expect(validateEnv({ ...base, S3_REGION: region }).S3_REGION).toBe(
          region,
        );
      },
    );

    it.each([
      'seoul',
      'AP-NORTHEAST-2',
      'ap-northeast',
      'ap-northeast-2/x',
      '',
    ])('리전 모양이 틀리면 던진다 %s', (region) => {
      expect(() => validateEnv({ ...base, S3_REGION: region })).toThrow(
        'S3_REGION',
      );
    });

    it.each([
      'http://127.0.0.1:9090',
      'https://s3.example.com',
      'http://s3:9090',
    ])('엔드포인트는 http(s) 주소면 통과한다 %s', (endpoint) => {
      expect(validateEnv({ ...base, S3_ENDPOINT: endpoint }).S3_ENDPOINT).toBe(
        endpoint,
      );
    });

    it.each(['not a url', '127.0.0.1:9090', 'ftp://127.0.0.1:9090'])(
      '엔드포인트가 http(s) 주소가 아니면 던진다 %s',
      (endpoint) => {
        expect(() => validateEnv({ ...base, S3_ENDPOINT: endpoint })).toThrow(
          'S3_ENDPOINT',
        );
      },
    );

    // OCI Object Storage는 공개 읽기 주소가 S3 호환 접속 주소와 달라서 따로 받는다. 비우면 없는 값이다.
    it('공개 주소는 비워 두거나 http(s) 주소다', () => {
      const oci =
        'https://objectstorage.ap-osaka-1.oraclecloud.com/n/ns/b/gamza-bucket/o';
      expect(validateEnv(base).S3_PUBLIC_URL).toBeUndefined();
      expect(validateEnv({ ...base, S3_PUBLIC_URL: '' }).S3_PUBLIC_URL).toBe(
        undefined,
      );
      expect(validateEnv({ ...base, S3_PUBLIC_URL: oci }).S3_PUBLIC_URL).toBe(
        oci,
      );
      expect(() =>
        validateEnv({ ...base, S3_PUBLIC_URL: 'objectstorage/n/ns' }),
      ).toThrow('S3_PUBLIC_URL');
    });
  });

  it('오류 메시지에 비밀값을 싣지 않는다', () => {
    const tooShort = Buffer.alloc(16, 'z').toString('base64');
    let message = '';
    try {
      validateEnv({ JWT_SECRET: tooShort });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain('JWT_SECRET');
    expect(message).not.toContain(tooShort);
  });
});

// 챗봇(M7). 옛 gemini.api.key는 비면 앱이 뜨지 않았다(@NotBlank). 새 서버는 운영에서만 필수로 막고, 개발에서는 비워 두면 챗봇 요청이 500이다.
describe('챗봇 설정', () => {
  const prod = {
    ...base,
    ...github,
    ...database,
    ...storage,
    COOKIE_DOMAIN: '.gamza.xyz',
    NODE_ENV: 'production',
  };

  it('GEMINI_API_KEY는 개발에서 비워 둘 수 있다(없음과 빈 문자열은 같다)', () => {
    expect(validateEnv(base).GEMINI_API_KEY).toBeUndefined();
    expect(
      validateEnv({ ...base, GEMINI_API_KEY: '' }).GEMINI_API_KEY,
    ).toBeUndefined();
  });

  it('운영에서는 GEMINI_API_KEY가 필수다. 없거나 비어 있으면 던진다', () => {
    expect(() => validateEnv(prod)).toThrow(/GEMINI_API_KEY/);
    expect(() => validateEnv({ ...prod, GEMINI_API_KEY: '' })).toThrow(
      /GEMINI_API_KEY/,
    );
    expect(validateEnv({ ...prod, ...gemini }).GEMINI_API_KEY).toBe(
      gemini.GEMINI_API_KEY,
    );
  });

  // 옛 설정의 gemini-2.5-flash가 아니다(무료 등급 한도 표에서 사라졌다). 이유는 docs/m7-chatbot-plan.md 6절.
  it('GEMINI_MODEL의 기본값은 gemini-3.5-flash-lite다', () => {
    expect(validateEnv(base).GEMINI_MODEL).toBe('gemini-3.5-flash-lite');
    expect(
      validateEnv({ ...base, GEMINI_MODEL: 'gemini-test' }).GEMINI_MODEL,
    ).toBe('gemini-test');
  });

  // 옛 master 설정은 0(캐시 끔)이다.
  it('CHATBOT_CACHE_TTL_SECONDS의 기본값은 0이고 문자열 숫자를 숫자로 바꾼다', () => {
    expect(validateEnv(base).CHATBOT_CACHE_TTL_SECONDS).toBe(0);
    expect(
      validateEnv({ ...base, CHATBOT_CACHE_TTL_SECONDS: '300' })
        .CHATBOT_CACHE_TTL_SECONDS,
    ).toBe(300);
  });

  it.each(['-1', '1.5', 'abc'])(
    'CHATBOT_CACHE_TTL_SECONDS가 %s이면 던진다',
    (value) => {
      expect(() =>
        validateEnv({ ...base, CHATBOT_CACHE_TTL_SECONDS: value }),
      ).toThrow(/CHATBOT_CACHE_TTL_SECONDS/);
    },
  );
});
