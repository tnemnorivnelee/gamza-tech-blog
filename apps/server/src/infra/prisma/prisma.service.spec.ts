import { inspect } from 'node:util';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { PrismaService, toDatabaseConfig } from './prisma.service.js';

describe('toDatabaseConfig', () => {
  it('암호화해서 접속하고 %로 인코딩한 값을 푼다', () => {
    expect(
      toDatabaseConfig(
        'mysql://app%40blog:p%40ss%3Aw%2Frd%23@db.internal:3307/gamza',
      ),
    ).toEqual({
      host: 'db.internal',
      port: 3307,
      user: 'app@blog',
      password: 'p@ss:w/rd#',
      database: 'gamza',
      ssl: { rejectUnauthorized: false },
    });
  });

  it('포트가 없으면 3306이고 IPv6의 대괄호를 벗긴다', () => {
    expect(toDatabaseConfig('mysql://u@[::1]/gamza')).toMatchObject({
      host: '::1',
      port: 3306,
    });
  });

  // 오류 객체 전체(속성, cause 포함)를 글자로 펼쳐 비밀번호가 없는지 본다. 서버 로그에 그대로 찍히기 때문이다.
  it.each([
    ['인코딩하지 않은 특수문자', 'mysql://u:Hidden#Pass1@host:3306/gamza'],
    ['잘못된 % 표기', 'mysql://u:Hidden%zz@host:3306/gamza'],
    ['?옵션', 'mysql://u:HiddenPass@host:3306/gamza?ssl=true'],
    ['DB 이름 없음', 'mysql://u:HiddenPass@host:3306'],
  ])('%s: 비밀번호를 싣지 않은 오류를 낸다', (_, url) => {
    let printed = '';
    try {
      toDatabaseConfig(url);
    } catch (error) {
      printed = inspect(error);
    }
    expect(printed).toContain('DATABASE_URL');
    expect(printed).not.toContain('Hidden');
  });
});

// DB 없이 하는 시험이다. 연결은 첫 쿼리 때 열리므로 부품을 만들기만 해서는 DB에 닿지 않는다.
const serviceWith = (url?: string) =>
  new PrismaService(
    new ConfigService<EnvironmentVariables, true>(
      url === undefined ? {} : { DATABASE_URL: url },
    ),
  );

describe('PrismaService', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // DATABASE_URL은 개발에서 비워 둘 수 있다(env.validation.ts). 어댑터에 undefined가 가면 생성자가 TypeError로 죽으므로 막는다.
  it('DATABASE_URL이 없어도 만들어진다(서버는 뜬다)', () => {
    vi.stubEnv('DATABASE_URL', undefined);
    expect(() => serviceWith()).not.toThrow();
  });

  it('주소가 비어 있으면 첫 쿼리에서 주소 형식 오류로 막힌다', async () => {
    vi.stubEnv('DATABASE_URL', undefined);
    const service = serviceWith();
    await expect(service.$queryRaw`SELECT 1`).rejects.toThrow(
      /connection string/,
    );
    await service.onModuleDestroy();
  });

  // 연결 풀은 스스로 닫히지 않는다. 앱을 닫을 때 연결을 닫지 않으면 프로세스가 끝나지 않을 수 있다.
  it('앱이 닫힐 때 연결을 닫는다', async () => {
    const service = serviceWith('mysql://test@127.0.0.1:3306/test');
    const disconnect = vi.spyOn(service, '$disconnect');
    await service.onModuleDestroy();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});
