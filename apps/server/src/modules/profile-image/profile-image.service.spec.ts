import { Logger } from '@nestjs/common';
import { BusinessException } from '../../common/error/business.exception.js';
import { ErrorCode } from '../../common/error/error-code.js';
import { InMemoryImageStorage } from '../../infra/storage/in-memory-image-storage.js';
import type { ImageFile } from '../../infra/storage/image-storage.js';
import { createReadCache } from '../../../test/support/fake-redis.js';
import type { ProfileImageRepository } from './profile-image.repository.js';
import { ProfileImageService } from './profile-image.service.js';

const file = (originalName = 'me.png', size = 3): ImageFile => ({
  originalName,
  size,
  buffer: Buffer.from('abc'),
});

// 저장소는 가짜, 파일 저장소는 메모리 가짜, 캐시는 가짜 Redis 위의 진짜 ReadCache다.
function setup() {
  const repo = {
    findUserWithImage: vi
      .fn()
      .mockResolvedValue({ userId: 7n, imageUrl: null }),
    replaceImage: vi
      .fn()
      .mockImplementation((_userId: bigint, imageUrl: string) =>
        Promise.resolve({ id: 42n, imageUrl }),
      ),
    deleteImages: vi.fn().mockResolvedValue(undefined),
  };
  const storage = new InMemoryImageStorage();
  const { redis, cache } = createReadCache();
  const service = new ProfileImageService(
    repo as unknown as ProfileImageRepository,
    storage,
    cache,
  );
  // 이 사용자와 다른 사용자의 캐시 키다. 쓰기는 이 사용자의 키 하나만 지워야 한다.
  const CACHED = ['cache:userProfile:octo', 'cache:userProfile:boss'];
  const seedCache = () => CACHED.forEach((key) => redis.values.set(key, '1'));
  return { repo, storage, redis, service, seedCache };
}

describe('ProfileImageService', () => {
  describe('updateProfileImage', () => {
    it('이미지가 없던 사용자: profile-images 폴더에 올리고 DB에 넣은 행의 id와 주소를 준다', async () => {
      const { service, repo, storage } = setup();

      const result = await service.updateProfileImage('octo', file('me.png'));

      const [[key]] = [...storage.files.entries()];
      expect(key.startsWith('profile-images/')).toBe(true);
      expect(key.endsWith('_me.png')).toBe(true);
      expect(result).toEqual({
        id: 42,
        imageUrl: `${storage.bucketUrl}${key}`,
      });
      expect(repo.replaceImage).toHaveBeenCalledWith(
        7n,
        `${storage.bucketUrl}${key}`,
      );
      expect(repo.findUserWithImage).toHaveBeenCalledWith('octo');
    });

    it('옛 이미지가 있으면 저장소에서 먼저 지우고 새 파일을 올린 뒤 DB 행을 바꾼다', async () => {
      const { service, repo, storage } = setup();
      const oldUrl = await storage.uploadFile(
        file('old.png'),
        'profile-images',
      );
      repo.findUserWithImage.mockResolvedValue({
        userId: 7n,
        imageUrl: oldUrl,
      });
      const order: string[] = [];
      const realDelete = storage.deleteByUrl.bind(storage);
      const realUpload = storage.uploadFile.bind(storage);
      vi.spyOn(storage, 'deleteByUrl').mockImplementation((url) => {
        order.push('delete');
        return realDelete(url);
      });
      vi.spyOn(storage, 'uploadFile').mockImplementation((f, prefix) => {
        order.push('upload');
        return realUpload(f, prefix);
      });
      repo.replaceImage.mockImplementation((...args: [bigint, string]) => {
        order.push('db');
        return Promise.resolve({ id: 43n, imageUrl: args[1] });
      });

      await service.updateProfileImage('octo', file('new.png'));

      expect(order).toEqual(['delete', 'upload', 'db']);
      expect(storage.files.size).toBe(1);
      expect([...storage.files.keys()][0].endsWith('_new.png')).toBe(true);
    });

    it('성공하면 그 사용자의 userProfile 캐시 키만 지운다', async () => {
      const { service, redis, seedCache } = setup();
      seedCache();

      await service.updateProfileImage('octo', file());

      expect([...redis.values.keys()]).toEqual(['cache:userProfile:boss']);
    });

    it('사용자가 없으면 400 C003이고 파일 검사보다 먼저다(저장소는 건드리지 않는다)', async () => {
      const { service, repo, storage } = setup();
      repo.findUserWithImage.mockResolvedValue(null);

      // 확장자도 틀린 파일이지만 사용자 확인이 먼저라서 C003이다.
      await expect(
        service.updateProfileImage('ghost', file('x.txt')),
      ).rejects.toMatchObject({ errorCode: ErrorCode.ENTITY_NOT_FOUND });
      expect(storage.files.size).toBe(0);
      expect(repo.replaceImage).not.toHaveBeenCalled();
    });

    it.each([
      ['비어 있음', file('a.png', 0), ErrorCode.PROFILE_IMAGE_EMPTY],
      [
        '3MB 초과',
        file('a.png', 3 * 1024 * 1024 + 1),
        ErrorCode.PROFILE_IMAGE_SIZE_EXCEEDED,
      ],
      ['확장자 아님', file('a.txt'), ErrorCode.PROFILE_IMAGE_INVALID_TYPE],
    ])(
      '파일 검사에 걸리면(%s) 옛 이미지를 지우지 않고 캐시도 그대로다',
      async (_name, bad, code) => {
        const { service, repo, storage, redis, seedCache } = setup();
        const oldUrl = await storage.uploadFile(
          file('old.png'),
          'profile-images',
        );
        repo.findUserWithImage.mockResolvedValue({
          userId: 7n,
          imageUrl: oldUrl,
        });
        seedCache();

        await expect(
          service.updateProfileImage('octo', bad),
        ).rejects.toMatchObject({ errorCode: code });

        expect(storage.files.size).toBe(1);
        expect(repo.replaceImage).not.toHaveBeenCalled();
        expect(redis.values.size).toBe(2);
      },
    );

    // 옛 코드의 구멍: 옛 이미지 삭제가 실패하면 전체가 실패해서, 저장소 주소가 아닌 GitHub 아바타 주소를 가진 사용자는 이미지를 바꿀 수 없다.
    it('옛 이미지 주소가 이 저장소 것이 아니면 500 U012로 실패하고 올리지도 DB를 바꾸지도 않는다', async () => {
      const { service, repo, storage, redis, seedCache } = setup();
      repo.findUserWithImage.mockResolvedValue({
        userId: 7n,
        imageUrl: 'https://avatars.githubusercontent.com/u/1?v=4',
      });
      seedCache();

      await expect(
        service.updateProfileImage('octo', file()),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.PROFILE_IMAGE_DELETE_FAILED,
      });

      expect(storage.files.size).toBe(0);
      expect(repo.replaceImage).not.toHaveBeenCalled();
      expect(redis.values.size).toBe(2);
    });

    it('올리기가 실패하면 DB는 그대로이고 캐시도 지우지 않는다(옛 파일은 이미 지워졌다)', async () => {
      const { service, repo, storage, redis, seedCache } = setup();
      const oldUrl = await storage.uploadFile(
        file('old.png'),
        'profile-images',
      );
      repo.findUserWithImage.mockResolvedValue({
        userId: 7n,
        imageUrl: oldUrl,
      });
      vi.spyOn(storage, 'uploadFile').mockRejectedValue(new Error('S3 장애'));
      seedCache();

      await expect(service.updateProfileImage('octo', file())).rejects.toThrow(
        'S3 장애',
      );

      expect(repo.replaceImage).not.toHaveBeenCalled();
      expect(storage.files.size).toBe(0);
      expect(redis.values.size).toBe(2);
    });

    it('DB 교체가 실패하면 올린 파일은 남고 캐시는 그대로다(옛 코드도 같다)', async () => {
      const { service, repo, storage, redis, seedCache } = setup();
      repo.replaceImage.mockRejectedValue(new Error('DB 장애'));
      seedCache();

      await expect(service.updateProfileImage('octo', file())).rejects.toThrow(
        'DB 장애',
      );

      expect(storage.files.size).toBe(1);
      expect(redis.values.size).toBe(2);
    });
  });

  describe('deleteProfileImage', () => {
    it('이미지가 있으면 저장소에서 지우고 DB 행을 지우고 캐시 키를 지운다', async () => {
      const { service, repo, storage, redis, seedCache } = setup();
      const url = await storage.uploadFile(file(), 'profile-images');
      repo.findUserWithImage.mockResolvedValue({ userId: 7n, imageUrl: url });
      seedCache();

      await service.deleteProfileImage('octo');

      expect(storage.files.size).toBe(0);
      expect(repo.deleteImages).toHaveBeenCalledWith(7n);
      expect([...redis.values.keys()]).toEqual(['cache:userProfile:boss']);
    });

    // 옛 메서드가 이미지가 없어도 정상으로 끝나서 @CacheEvict가 돈다.
    it('이미지가 없어도 성공이고 DB는 건드리지 않지만 캐시 키는 지운다', async () => {
      const { service, repo, redis, seedCache } = setup();
      seedCache();

      await expect(service.deleteProfileImage('octo')).resolves.toBeUndefined();

      expect(repo.deleteImages).not.toHaveBeenCalled();
      expect([...redis.values.keys()]).toEqual(['cache:userProfile:boss']);
    });

    it('사용자가 없으면 400 C003이다', async () => {
      const { service, repo } = setup();
      repo.findUserWithImage.mockResolvedValue(null);

      await expect(service.deleteProfileImage('ghost')).rejects.toMatchObject({
        errorCode: ErrorCode.ENTITY_NOT_FOUND,
      });
    });

    // 옛 catch (BusinessException e)는 저장소의 "주소가 이 저장소 것이 아님" 오류를 무시한다.
    it('저장소 삭제가 BusinessException으로 실패하면 무시하고 DB 행은 지운다', async () => {
      const { service, repo, redis, seedCache } = setup();
      repo.findUserWithImage.mockResolvedValue({
        userId: 7n,
        imageUrl: 'https://avatars.githubusercontent.com/u/1?v=4',
      });
      seedCache();

      await expect(service.deleteProfileImage('octo')).resolves.toBeUndefined();

      expect(repo.deleteImages).toHaveBeenCalledWith(7n);
      expect([...redis.values.keys()]).toEqual(['cache:userProfile:boss']);
    });

    it('BusinessException이 아닌 오류는 무시하지 않는다(DB 행도 캐시도 그대로)', async () => {
      const { service, repo, storage, redis, seedCache } = setup();
      repo.findUserWithImage.mockResolvedValue({
        userId: 7n,
        imageUrl: `${storage.bucketUrl}profile-images/a.png`,
      });
      vi.spyOn(storage, 'deleteByUrl').mockRejectedValue(
        new Error('연결 끊김'),
      );
      seedCache();

      await expect(service.deleteProfileImage('octo')).rejects.toThrow(
        '연결 끊김',
      );

      expect(repo.deleteImages).not.toHaveBeenCalled();
      expect(redis.values.size).toBe(2);
    });

    it('저장된 주소가 비어 있으면 400 U008이고 저장소는 부르지 않는다', async () => {
      const { service, repo, storage } = setup();
      repo.findUserWithImage.mockResolvedValue({ userId: 7n, imageUrl: '  ' });
      const deleteSpy = vi.spyOn(storage, 'deleteByUrl');

      await expect(service.deleteProfileImage('octo')).rejects.toMatchObject({
        errorCode: ErrorCode.PROFILE_IMAGE_EMPTY,
      });

      expect(deleteSpy).not.toHaveBeenCalled();
      expect(repo.deleteImages).not.toHaveBeenCalled();
    });

    it('BusinessException을 던지는 저장소 오류는 BusinessException 그대로다(타입 확인)', async () => {
      const { storage } = setup();
      await expect(
        storage.deleteByUrl('https://example.com/x.png'),
      ).rejects.toBeInstanceOf(BusinessException);
    });
  });

  // 로그인 뒤 GitHub 아바타를 프로필 이미지로 잇는다(옛 getGithubEnrichmentState + enrichGithubDataIfMissing의 프로필 이미지 부분).
  // 내려받기는 전역 fetch를 가짜로 바꿔 확인한다. 캐시는 지우지 않는다(옛 코드에 @CacheEvict가 없다).
  describe('attachGithubAvatarIfAbsent', () => {
    const AVATAR = 'https://avatars.githubusercontent.com/u/1001?v=4';
    const fetchMock = vi.fn<typeof fetch>();
    let warn: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      vi.stubGlobal('fetch', fetchMock);
      // 응답은 한 번 읽으면 비므로 부를 때마다 새로 만든다.
      fetchMock.mockImplementation(() => Promise.resolve(new Response('abc')));
      warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      fetchMock.mockReset();
      vi.restoreAllMocks();
    });

    it('프로필 이미지가 없으면 내려받아 profile-images 폴더에 올리고 행으로 잇는다. 캐시는 지우지 않는다', async () => {
      const { service, repo, storage, redis, seedCache } = setup();
      seedCache();

      await service.attachGithubAvatarIfAbsent('octo', AVATAR);

      expect(fetchMock.mock.calls[0]?.[0]).toBe(AVATAR);
      const [[key, stored]] = [...storage.files.entries()];
      expect(key.startsWith('profile-images/')).toBe(true);
      // 아바타 경로(/u/1001)에는 확장자가 없어서 이름이 "1001"이고 내용 종류는 octet-stream이다(옛 코드와 같다).
      expect(key.endsWith('_1001')).toBe(true);
      expect(stored.contentType).toBe('application/octet-stream');
      expect(stored.buffer.toString()).toBe('abc');
      expect(repo.findUserWithImage).toHaveBeenCalledWith('octo');
      expect(repo.replaceImage).toHaveBeenCalledWith(
        7n,
        `${storage.bucketUrl}${key}`,
      );
      expect(redis.values.size).toBe(2);
    });

    it('이미 글자가 있는 프로필 이미지 주소가 있으면 아무것도 하지 않는다', async () => {
      const { service, repo, storage } = setup();
      repo.findUserWithImage.mockResolvedValue({
        userId: 7n,
        imageUrl: 'https://x.test/mine.png',
      });

      await service.attachGithubAvatarIfAbsent('octo', AVATAR);

      expect(fetchMock).not.toHaveBeenCalled();
      expect(repo.replaceImage).not.toHaveBeenCalled();
      expect(storage.files.size).toBe(0);
    });

    // 옛 needsProfileImage: 행이 없거나 주소에 글자가 없으면 필요하다. 공백뿐인 행은 새 행으로 바뀐다.
    it('주소가 공백뿐인 행은 없는 것으로 보고 바꾼다', async () => {
      const { service, repo } = setup();
      repo.findUserWithImage.mockResolvedValue({ userId: 7n, imageUrl: '  ' });

      await service.attachGithubAvatarIfAbsent('octo', AVATAR);

      expect(repo.replaceImage).toHaveBeenCalledOnce();
    });

    it.each([null, '', '   '])(
      'GitHub가 준 아바타 주소가 비어 있으면(%j) 내려받지 않는다',
      async (avatarUrl) => {
        const { service, repo } = setup();

        await service.attachGithubAvatarIfAbsent('octo', avatarUrl);

        expect(fetchMock).not.toHaveBeenCalled();
        expect(repo.replaceImage).not.toHaveBeenCalled();
      },
    );

    it('사용자가 없으면 404 U001이다', async () => {
      const { service, repo } = setup();
      repo.findUserWithImage.mockResolvedValue(null);

      await expect(
        service.attachGithubAvatarIfAbsent('ghost', AVATAR),
      ).rejects.toMatchObject({ errorCode: ErrorCode.USER_NOT_FOUND });

      expect(fetchMock).not.toHaveBeenCalled();
    });

    // 옛 코드는 아바타가 있는지 보기 전에 사용자부터 읽는다(없으면 U001).
    it('사용자가 없으면 아바타 주소가 비어 있어도 404 U001이다', async () => {
      const { service, repo } = setup();
      repo.findUserWithImage.mockResolvedValue(null);

      await expect(
        service.attachGithubAvatarIfAbsent('ghost', null),
      ).rejects.toMatchObject({ errorCode: ErrorCode.USER_NOT_FOUND });
    });

    // 옛 validateUrl은 try 밖이라 BusinessException이 그대로 올라간다(로그인 쪽이 로그만 남긴다).
    it('주소 검사에 걸리면 던지고 내려받지 않는다', async () => {
      const { service, repo } = setup();

      await expect(
        service.attachGithubAvatarIfAbsent('octo', 'https://img.test/a'),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.PROFILE_IMAGE_INVALID_TYPE,
      });

      expect(fetchMock).not.toHaveBeenCalled();
      expect(repo.replaceImage).not.toHaveBeenCalled();
    });

    // 옛 catch (BusinessException)은 올리기 실패(HTTPS 아님, 내려받기 실패 등)를 경고만 남기고 넘어간다.
    it.each([
      ['HTTPS가 아니면', 'http://avatars.githubusercontent.com/u/1001'],
      ['내려받기가 실패하면', AVATAR],
    ])('%s 경고만 남기고 넘어가며 DB는 쓰지 않는다', async (_name, url) => {
      const { service, repo, storage } = setup();
      fetchMock.mockImplementation(() =>
        Promise.resolve(new Response('nope', { status: 404 })),
      );

      await expect(
        service.attachGithubAvatarIfAbsent('octo', url),
      ).resolves.toBeUndefined();

      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/^프로필 이미지 업로드 실패\(계속 진행\): .+/),
      );
      expect(repo.replaceImage).not.toHaveBeenCalled();
      expect(storage.files.size).toBe(0);
    });

    it('저장소가 BusinessException으로 올리기에 실패해도 경고만 남기고 넘어간다', async () => {
      const { service, repo, storage } = setup();
      vi.spyOn(storage, 'uploadFile').mockRejectedValue(
        new BusinessException(ErrorCode.PROFILE_IMAGE_UPLOAD_FAILED),
      );

      await expect(
        service.attachGithubAvatarIfAbsent('octo', AVATAR),
      ).resolves.toBeUndefined();

      expect(warn).toHaveBeenCalledOnce();
      expect(repo.replaceImage).not.toHaveBeenCalled();
    });

    it('BusinessException이 아닌 오류는 무시하지 않고 DB도 쓰지 않는다', async () => {
      const { service, repo, storage } = setup();
      vi.spyOn(storage, 'uploadFile').mockRejectedValue(new Error('연결 끊김'));

      await expect(
        service.attachGithubAvatarIfAbsent('octo', AVATAR),
      ).rejects.toThrow('연결 끊김');

      expect(repo.replaceImage).not.toHaveBeenCalled();
    });
  });
});
