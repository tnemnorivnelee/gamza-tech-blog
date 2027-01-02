import { type AddressInfo, createServer, type Socket } from 'node:net';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Redis } from 'ioredis';
import { RedisModule } from './redis.module.js';

describe('RedisModule', () => {
  const sockets: Socket[] = [];
  // 연결은 받지만 아무 답도 하지 않는 서버다(멈춘 Redis).
  const silent = createServer((socket) => sockets.push(socket));

  afterAll(() => {
    for (const socket of sockets) socket.destroy();
    silent.close();
  });

  const connect = async (port: number) => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          ignoreEnvVars: true,
          load: [() => ({ REDIS_HOST: '127.0.0.1', REDIS_PORT: port })],
        }),
        RedisModule,
      ],
    }).compile();
    const redis = moduleRef.get(Redis);
    redis.on('error', () => {}); // 연결 실패는 아래에서 명령의 결과로 확인한다.
    return { moduleRef, redis };
  };

  it.each(['멈춤', '꺼짐'])(
    'Redis가 %s 상태면 명령이 2초 안에 실패한다',
    async (state) => {
      await new Promise<void>((done) => silent.listen(0, '127.0.0.1', done));
      const { port } = silent.address() as AddressInfo;
      if (state === '꺼짐')
        await new Promise((done) => {
          for (const socket of sockets) socket.destroy();
          silent.close(done);
        });
      const { moduleRef, redis } = await connect(port);
      const started = Date.now();

      await expect(redis.get('key')).rejects.toThrow();

      expect(Date.now() - started).toBeLessThan(2000);
      await moduleRef.close();
      if (silent.listening)
        await new Promise((done) => {
          for (const socket of sockets) socket.destroy();
          silent.close(done);
        });
    },
  );
});
