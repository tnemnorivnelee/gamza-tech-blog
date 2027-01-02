import { Logger } from '@nestjs/common';
import { ErrorCode } from '../../common/error/error-code.js';
import { InMemoryImageStorage } from '../../infra/storage/in-memory-image-storage.js';
import { createReadCache } from '../../../test/support/fake-redis.js';
import type { TokenStore } from '../auth/token-store.js';
import type { PostService } from '../post/post.service.js';
import type {
  PublicProfile,
  UserProfile,
  UserQueryRepository,
} from './user-query.repository.js';
import type { ProfileFields } from './dto/profile-request.js';
import type { UserWriteRepository } from './user-write.repository.js';
import { UserService } from './user.service.js';

const profile = (overrides: Partial<UserProfile> = {}): UserProfile => ({
  githubId: 'octo',
  nickname: '감자',
  name: '박지훈',
  email: 'octo@example.com',
  profileImageUrl: 'https://img.test/p.png',
  position: 'BACKEND',
  role: 'USER',
  studentNumber: '20231234',
  gamjaBatch: 9,
  createdAt: new Date('2025-07-27T21:08:37.999Z'),
  updatedAt: new Date('2025-08-05T10:20:30.123Z'),
  ...overrides,
});

const target: PublicProfile = {
  githubId: 'octo',
  nickname: '감자',
  gamjaBatch: 9,
  profileImageUrl: null,
};
const ACTIVITY = {
  likedPostCount: 5,
  writtenPostCount: 10,
  writtenCommentCount: 20,
};
const POSTS = {
  content: [],
  page: 0,
  size: 20,
  totalElements: 0,
  totalPages: 0,
};

function setup() {
  const repo = {
    findProfileByGithubId: vi.fn().mockResolvedValue(profile()),
    findPublicProfileByNickname: vi.fn().mockResolvedValue(target),
    countActivity: vi.fn().mockResolvedValue(ACTIVITY),
    findPendingUsers: vi.fn().mockResolvedValue([]),
  };
  const writes = {
    existsByStudentNumber: vi.fn().mockResolvedValue(false),
    completeProfile: vi
      .fn()
      .mockResolvedValue({ status: 'UPDATED', profile: profile() }),
    updateProfile: vi
      .fn()
      .mockResolvedValue({ status: 'UPDATED', profile: profile() }),
    approve: vi.fn().mockResolvedValue({ status: 'APPROVED' }),
    findForWithdraw: vi.fn().mockResolvedValue({
      userId: 7n,
      postImageUrls: [],
      profileImageUrl: null,
    }),
    withdraw: vi.fn().mockResolvedValue(undefined),
  };
  const storage = new InMemoryImageStorage();
  const tokenStore = { endAllLogins: vi.fn().mockResolvedValue(undefined) };
  const logWarn = vi
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => {});
  // 공개 프로필은 캐시가 붙은 getMyPosts가 아니라 캐시 없는 findPostsByWriter로 글 목록을 읽는다(옛 postQueryPort 직접 호출).
  const posts = {
    findPostsByWriter: vi.fn().mockResolvedValue(POSTS),
    getMyPosts: vi.fn().mockResolvedValue(POSTS),
  };
  // 캐시는 가짜 Redis 위의 진짜 ReadCache다. 시험마다 새로 만들어서 앞 시험의 캐시가 남지 않는다.
  const { redis, cache } = createReadCache();
  return {
    repo,
    writes,
    posts,
    redis,
    storage,
    logWarn,
    tokenStore,
    service: new UserService(
      repo as unknown as UserQueryRepository,
      writes as unknown as UserWriteRepository,
      posts as unknown as PostService,
      cache,
      storage,
      tokenStore as unknown as TokenStore,
    ),
  };
}

describe('UserService', () => {
  describe('getCurrentUserProfile', () => {
    it('날짜는 초까지만 쓴 문자열이고 나머지는 그대로다', async () => {
      const { service, repo } = setup();
      expect(await service.getCurrentUserProfile('octo')).toEqual({
        githubId: 'octo',
        nickname: '감자',
        name: '박지훈',
        email: 'octo@example.com',
        profileImageUrl: 'https://img.test/p.png',
        position: 'BACKEND',
        role: 'USER',
        studentNumber: '20231234',
        gamjaBatch: 9,
        createdAt: '2025-07-27T21:08:37',
        updatedAt: '2025-08-05T10:20:30',
      });
      expect(repo.findProfileByGithubId).toHaveBeenCalledWith('octo');
    });

    it('값이 없는 칸은 키가 빠지지 않고 null이다(가입 전 사용자)', async () => {
      const { service, repo } = setup();
      repo.findProfileByGithubId.mockResolvedValue(
        profile({
          email: null,
          profileImageUrl: null,
          position: null,
          studentNumber: null,
          gamjaBatch: null,
          role: 'PRE_REGISTER',
        }),
      );
      const response = await service.getCurrentUserProfile('octo');
      expect(response).toMatchObject({
        email: null,
        profileImageUrl: null,
        position: null,
        studentNumber: null,
        gamjaBatch: null,
        role: 'PRE_REGISTER',
      });
      expect(Object.keys(response)).toHaveLength(11);
    });

    it('사용자가 없으면 404 U001이다', async () => {
      const { service, repo } = setup();
      repo.findProfileByGithubId.mockResolvedValue(null);
      await expect(
        service.getCurrentUserProfile('ghost'),
      ).rejects.toMatchObject({ errorCode: ErrorCode.USER_NOT_FOUND });
    });
  });

  it('getActivitySummary는 저장소의 세 개수를 그대로 준다', async () => {
    const { service, repo } = setup();
    expect(await service.getActivitySummary('octo')).toEqual(ACTIVITY);
    expect(repo.countActivity).toHaveBeenCalledWith('octo');
  });

  describe('getPublicProfileByNickname', () => {
    it('프로필, 활동, 그 사용자의 글 목록을 묶는다(githubId는 싣지 않는다)', async () => {
      const { service, repo, posts } = setup();
      const page = { page: 1, size: 20 };
      expect(await service.getPublicProfileByNickname('감자', page)).toEqual({
        profile: { profileImageUrl: null, nickname: '감자', gamjaBatch: 9 },
        activity: ACTIVITY,
        posts: POSTS,
      });
      expect(repo.findPublicProfileByNickname).toHaveBeenCalledWith('감자');
      expect(repo.countActivity).toHaveBeenCalledWith('octo');
      expect(posts.findPostsByWriter).toHaveBeenCalledWith('octo', page);
      expect(posts.getMyPosts).not.toHaveBeenCalled();
    });

    it('응답의 닉네임은 요청 값이 아니라 저장된 값이다', async () => {
      const { service } = setup();
      const response = await service.getPublicProfileByNickname('OCTO', {
        page: 0,
        size: 20,
      });
      expect(response.profile.nickname).toBe('감자');
    });

    it('닉네임이 없으면 404 U001이고 활동과 글은 읽지 않는다', async () => {
      const { service, repo, posts } = setup();
      repo.findPublicProfileByNickname.mockResolvedValue(null);
      await expect(
        service.getPublicProfileByNickname('없음', { page: 0, size: 20 }),
      ).rejects.toMatchObject({ errorCode: ErrorCode.USER_NOT_FOUND });
      expect(repo.countActivity).not.toHaveBeenCalled();
      expect(posts.findPostsByWriter).not.toHaveBeenCalled();
    });
  });

  it('getPendingUsers는 저장소의 목록을 주고, 가입 요청 시각은 초까지의 문자열로 바꾼다', async () => {
    const { service, repo } = setup();
    const user = { userId: 3, gamjaBatch: null, name: '이름', position: null };
    repo.findPendingUsers.mockResolvedValue([
      { ...user, requestedAt: new Date('2026-12-30T14:05:09.120Z') },
    ]);
    expect(await service.getPendingUsers()).toEqual([
      { ...user, requestedAt: '2026-12-30T14:05:09' },
    ]);
  });

  // 옛 @Cacheable: userProfile(키 githubId), publicProfileAggregate(키 "닉네임-쪽 번호-쪽 크기"). 둘 다 만료는 5분이다.
  describe('읽기 캐시', () => {
    describe('getCurrentUserProfile', () => {
      it('userProfile 이름에 githubId 키로 5분 동안 저장하고, 다시 부르면 저장소를 부르지 않고 같은 값을 준다', async () => {
        const { service, repo, redis } = setup();
        const miss = await service.getCurrentUserProfile('octo');
        expect(redis.ttls.get('cache:userProfile:octo')).toBe(300);
        expect(await service.getCurrentUserProfile('octo')).toEqual(miss);
        expect(repo.findProfileByGithubId).toHaveBeenCalledTimes(1);
      });

      it('사용자마다 따로 저장한다', async () => {
        const { service, redis } = setup();
        await service.getCurrentUserProfile('octo');
        await service.getCurrentUserProfile('boss');
        expect([...redis.values.keys()].sort()).toEqual([
          'cache:userProfile:boss',
          'cache:userProfile:octo',
        ]);
      });

      it('없는 사용자의 404는 저장하지 않는다', async () => {
        const { service, repo, redis } = setup();
        repo.findProfileByGithubId.mockResolvedValue(null);
        await expect(service.getCurrentUserProfile('ghost')).rejects.toThrow();
        await expect(service.getCurrentUserProfile('ghost')).rejects.toThrow();
        expect(redis.values.size).toBe(0);
        expect(repo.findProfileByGithubId).toHaveBeenCalledTimes(2);
      });
    });

    describe('getPublicProfileByNickname', () => {
      const page = { page: 1, size: 20 };

      it('publicProfileAggregate 이름에 "닉네임-쪽-크기" 키로 5분 동안 저장하고, 다시 부르면 아무것도 읽지 않고 같은 값을 준다', async () => {
        const { service, repo, posts, redis } = setup();
        const miss = await service.getPublicProfileByNickname('감자', page);
        expect(redis.ttls.get('cache:publicProfileAggregate:감자-1-20')).toBe(
          300,
        );
        expect(await service.getPublicProfileByNickname('감자', page)).toEqual(
          miss,
        );
        expect(repo.findPublicProfileByNickname).toHaveBeenCalledTimes(1);
        expect(repo.countActivity).toHaveBeenCalledTimes(1);
        expect(posts.findPostsByWriter).toHaveBeenCalledTimes(1);
      });

      // 옛 키는 요청의 닉네임 그대로다. DB는 대소문자를 합쳐 찾지만 캐시는 따로 저장한다.
      it('닉네임의 대소문자를 합치지 않고 따로 저장한다', async () => {
        const { service, redis } = setup();
        await service.getPublicProfileByNickname('Cafe', page);
        await service.getPublicProfileByNickname('CAFE', page);
        expect([...redis.values.keys()].sort()).toEqual([
          'cache:publicProfileAggregate:CAFE-1-20',
          'cache:publicProfileAggregate:Cafe-1-20',
        ]);
      });

      it('쪽 번호나 크기가 다르면 따로 저장한다', async () => {
        const { service, redis } = setup();
        await service.getPublicProfileByNickname('감자', page);
        await service.getPublicProfileByNickname('감자', { page: 0, size: 20 });
        await service.getPublicProfileByNickname('감자', { page: 1, size: 10 });
        expect(redis.values.size).toBe(3);
      });

      // 옛 코드는 글 목록을 캐시가 붙은 getMyPosts가 아니라 postQueryPort로 직접 읽었다. 그래서 myPosts 캐시가 생기지 않는다.
      it('안쪽의 글 목록 조회는 캐시를 거치지 않아서 myPosts는 저장되지 않는다', async () => {
        const { service, redis } = setup();
        await service.getPublicProfileByNickname('감자', page);
        expect([...redis.values.keys()]).toEqual([
          'cache:publicProfileAggregate:감자-1-20',
        ]);
      });

      it('없는 닉네임의 404는 저장하지 않는다', async () => {
        const { service, repo, redis } = setup();
        repo.findPublicProfileByNickname.mockResolvedValue(null);
        await expect(
          service.getPublicProfileByNickname('없음', page),
        ).rejects.toThrow();
        expect(redis.values.size).toBe(0);
      });
    });

    it('getActivitySummary와 getPendingUsers는 캐시가 없다', async () => {
      const { service, repo, redis } = setup();
      await service.getActivitySummary('octo');
      await service.getActivitySummary('octo');
      await service.getPendingUsers();
      await service.getPendingUsers();
      expect(redis.values.size).toBe(0);
      expect(repo.countActivity).toHaveBeenCalledTimes(2);
      expect(repo.findPendingUsers).toHaveBeenCalledTimes(2);
    });
  });
  // 옛 UserServiceImpl.setupUserProfile·updateProfile과 AdminUserServiceImpl.approveUserProfile.
  // 캐시는 updateProfile만 그 사용자의 userProfile 키 하나를 지운다. 나머지는 지우지 않는다(옛 코드도 지우지 않았다).
  describe('프로필 쓰기', () => {
    const FIELDS: ProfileFields = {
      email: 'new@example.com',
      studentNumber: '20231234',
      gamjaBatch: 9,
      position: 'BACKEND',
    };
    const CACHED = [
      'cache:userProfile:octo',
      'cache:userProfile:boss',
      'cache:publicProfileAggregate:감자-0-20',
    ];
    const withCache = (redis: { values: Map<string, string> }) =>
      CACHED.forEach((key) => redis.values.set(key, '1'));

    describe('completeProfile', () => {
      it('저장소가 준 프로필을 응답으로 바꾼다(날짜는 초까지 쓴 문자열)', async () => {
        const { service, writes } = setup();
        writes.completeProfile.mockResolvedValue({
          status: 'UPDATED',
          profile: profile({ role: 'PENDING' }),
        });

        const response = await service.completeProfile('octo', FIELDS);

        expect(response).toMatchObject({
          githubId: 'octo',
          role: 'PENDING',
          createdAt: '2025-07-27T21:08:37',
          updatedAt: '2025-08-05T10:20:30',
        });
        expect(writes.completeProfile).toHaveBeenCalledWith('octo', FIELDS);
      });

      it('학번이 이미 있으면 409 U004(이메일 중복 코드)이고 저장하지 않는다', async () => {
        const { service, writes } = setup();
        writes.existsByStudentNumber.mockResolvedValue(true);

        await expect(
          service.completeProfile('octo', FIELDS),
        ).rejects.toMatchObject({ errorCode: ErrorCode.EMAIL_ALREADY_EXISTS });
        expect(writes.existsByStudentNumber).toHaveBeenCalledWith('20231234');
        expect(writes.completeProfile).not.toHaveBeenCalled();
      });

      it('사용자가 없으면 404 U001이다', async () => {
        const { service, writes } = setup();
        writes.completeProfile.mockResolvedValue({ status: 'USER_NOT_FOUND' });

        await expect(
          service.completeProfile('ghost', FIELDS),
        ).rejects.toMatchObject({ errorCode: ErrorCode.USER_NOT_FOUND });
      });

      it('이미 가입을 끝낸 사용자면 403 J005다', async () => {
        const { service, writes } = setup();
        writes.completeProfile.mockResolvedValue({
          status: 'NOT_PRE_REGISTER',
        });

        await expect(
          service.completeProfile('octo', FIELDS),
        ).rejects.toMatchObject({ errorCode: ErrorCode.AUTHENTICATION_FAILED });
      });

      it('캐시를 지우지 않는다', async () => {
        const { service, redis } = setup();
        withCache(redis);

        await service.completeProfile('octo', FIELDS);

        expect([...redis.values.keys()].sort()).toEqual([...CACHED].sort());
      });
    });

    describe('updateProfile', () => {
      it('저장소가 준 프로필을 응답으로 바꾸고, 학번 중복은 검사하지 않는다', async () => {
        const { service, writes } = setup();

        const response = await service.updateProfile('octo', FIELDS);

        expect(response).toMatchObject({
          githubId: 'octo',
          createdAt: '2025-07-27T21:08:37',
          updatedAt: '2025-08-05T10:20:30',
        });
        expect(writes.updateProfile).toHaveBeenCalledWith('octo', FIELDS);
        expect(writes.existsByStudentNumber).not.toHaveBeenCalled();
      });

      it('성공하면 그 사용자의 userProfile 키만 지운다', async () => {
        const { service, redis } = setup();
        withCache(redis);

        await service.updateProfile('octo', FIELDS);

        expect([...redis.values.keys()].sort()).toEqual([
          'cache:publicProfileAggregate:감자-0-20',
          'cache:userProfile:boss',
        ]);
      });

      it('사용자가 없으면 404 U001이고 캐시를 지우지 않는다', async () => {
        const { service, writes, redis } = setup();
        writes.updateProfile.mockResolvedValue({ status: 'USER_NOT_FOUND' });
        withCache(redis);

        await expect(
          service.updateProfile('octo', FIELDS),
        ).rejects.toMatchObject({
          errorCode: ErrorCode.USER_NOT_FOUND,
        });
        expect(redis.values.size).toBe(3);
      });

      it('저장이 실패하면 캐시를 지우지 않는다', async () => {
        const { service, writes, redis } = setup();
        writes.updateProfile.mockRejectedValue(new Error('유일 제약'));
        withCache(redis);

        await expect(service.updateProfile('octo', FIELDS)).rejects.toThrow(
          '유일 제약',
        );
        expect(redis.values.size).toBe(3);
      });
    });

    describe('approveUserProfile', () => {
      it('승인하면 아무것도 돌려주지 않고 캐시도 지우지 않는다', async () => {
        const { service, writes, redis } = setup();
        withCache(redis);

        expect(await service.approveUserProfile(7n)).toBeUndefined();

        expect(writes.approve).toHaveBeenCalledWith(7n);
        expect(redis.values.size).toBe(3);
      });

      it('사용자가 없으면 404 U001이다', async () => {
        const { service, writes } = setup();
        writes.approve.mockResolvedValue({ status: 'USER_NOT_FOUND' });

        await expect(service.approveUserProfile(7n)).rejects.toMatchObject({
          errorCode: ErrorCode.USER_NOT_FOUND,
        });
      });

      // 옛 UserNotPendingException은 INVALID_INPUT_VALUE(400 C001)였고, 사용자 지정 메시지는 응답에 나가지 않았다.
      it('PENDING이 아니면 400 C001이다', async () => {
        const { service, writes } = setup();
        writes.approve.mockResolvedValue({ status: 'NOT_PENDING' });

        await expect(service.approveUserProfile(7n)).rejects.toMatchObject({
          errorCode: ErrorCode.INVALID_INPUT_VALUE,
        });
      });
    });

    // 옛 withdraw의 순서: 사용자 확인 → 글 이미지 파일 → 프로필 이미지 확인·파일 → DB(트랜잭션 끝). 캐시는 지우지 않는다(옛 메서드에 @CacheEvict가 없다).
    describe('withdraw', () => {
      const put = (storage: InMemoryImageStorage, prefix: string) =>
        storage.uploadFile(
          { originalName: 'a.png', size: 1, buffer: Buffer.from('x') },
          prefix,
        );
      // 이 저장소의 주소가 아니라서 deleteByUrl이 BusinessException으로 실패하는 주소다(예: GitHub 아바타).
      const FOREIGN = 'https://avatars.githubusercontent.com/u/1?v=4';

      it('글 이미지와 프로필 이미지 파일을 저장소에서 지운 뒤 DB를 지운다. 캐시는 그대로다', async () => {
        const { service, writes, storage, redis } = setup();
        const postImage = await put(storage, 'post-images/59');
        const profileImage = await put(storage, 'profile-images');
        writes.findForWithdraw.mockResolvedValue({
          userId: 7n,
          postImageUrls: [postImage],
          profileImageUrl: profileImage,
        });
        withCache(redis);
        let filesWhenDbDeleted = -1;
        writes.withdraw.mockImplementation(() => {
          filesWhenDbDeleted = storage.files.size;
          return Promise.resolve();
        });

        await expect(service.withdraw('octo')).resolves.toBeUndefined();

        expect(writes.findForWithdraw).toHaveBeenCalledWith('octo');
        expect(filesWhenDbDeleted).toBe(0);
        expect(writes.withdraw).toHaveBeenCalledWith(7n);
        expect(redis.values.size).toBe(3);
      });

      it('모든 기기의 로그인을 먼저 끝낸다. 실패하면 파일도 DB도 지우지 않는다', async () => {
        const { service, writes, storage, tokenStore } = setup();
        writes.findForWithdraw.mockResolvedValue({
          userId: 7n,
          postImageUrls: [await put(storage, 'post-images/59')],
          profileImageUrl: null,
        });
        tokenStore.endAllLogins.mockRejectedValueOnce(
          new Error('Command timed out'),
        );

        await expect(service.withdraw('octo')).rejects.toThrow(
          'Command timed out',
        );

        expect(tokenStore.endAllLogins).toHaveBeenCalledWith('octo');
        expect(storage.files.size).toBe(1);
        expect(writes.withdraw).not.toHaveBeenCalled();
      });

      it('사용자가 없으면 404 U001이고 저장소도 DB도 부르지 않는다', async () => {
        const { service, writes, storage } = setup();
        writes.findForWithdraw.mockResolvedValue(null);
        const deleteSpy = vi.spyOn(storage, 'deleteByUrl');

        await expect(service.withdraw('ghost')).rejects.toMatchObject({
          errorCode: ErrorCode.USER_NOT_FOUND,
        });

        expect(deleteSpy).not.toHaveBeenCalled();
        expect(writes.withdraw).not.toHaveBeenCalled();
      });

      it('글도 프로필 이미지도 없으면 저장소를 부르지 않고 DB만 지운다', async () => {
        const { service, writes, storage } = setup();
        const deleteSpy = vi.spyOn(storage, 'deleteByUrl');

        await service.withdraw('octo');

        expect(deleteSpy).not.toHaveBeenCalled();
        expect(writes.withdraw).toHaveBeenCalledWith(7n);
      });

      // 옛 catch (BusinessException e)는 "이 저장소의 주소가 아님" 같은 저장소 오류를 경고만 남기고 넘어간다. 글 이미지와 프로필 이미지의 문구가 다르다.
      it('글 이미지 삭제가 BusinessException으로 실패하면 경고만 남기고 다음 이미지와 DB를 계속한다', async () => {
        const { service, writes, storage, logWarn } = setup();
        const second = await put(storage, 'post-images/60');
        writes.findForWithdraw.mockResolvedValue({
          userId: 7n,
          postImageUrls: [FOREIGN, second],
          profileImageUrl: null,
        });

        await expect(service.withdraw('octo')).resolves.toBeUndefined();

        expect(logWarn).toHaveBeenCalledWith(
          expect.stringMatching(/^포스트 이미지 S3 삭제 실패\(무시\): .+/),
        );
        expect(storage.files.size).toBe(0);
        expect(writes.withdraw).toHaveBeenCalledWith(7n);
      });

      it('프로필 이미지 삭제가 BusinessException으로 실패하면 경고만 남기고 DB를 계속한다', async () => {
        const { service, writes, logWarn } = setup();
        writes.findForWithdraw.mockResolvedValue({
          userId: 7n,
          postImageUrls: [],
          profileImageUrl: FOREIGN,
        });

        await expect(service.withdraw('octo')).resolves.toBeUndefined();

        expect(logWarn).toHaveBeenCalledWith(
          expect.stringMatching(/^S3 삭제 실패\(무시\): .+/),
        );
        expect(writes.withdraw).toHaveBeenCalledWith(7n);
      });

      it('글 이미지 삭제가 BusinessException이 아닌 오류로 실패하면 그대로 실패하고 DB는 부르지 않는다', async () => {
        const { service, writes, storage } = setup();
        writes.findForWithdraw.mockResolvedValue({
          userId: 7n,
          postImageUrls: [await put(storage, 'post-images/59')],
          profileImageUrl: null,
        });
        vi.spyOn(storage, 'deleteByUrl').mockRejectedValue(
          new Error('연결 끊김'),
        );

        await expect(service.withdraw('octo')).rejects.toThrow('연결 끊김');

        expect(writes.withdraw).not.toHaveBeenCalled();
      });

      it('프로필 이미지 삭제가 BusinessException이 아닌 오류로 실패하면 그대로 실패하고 DB는 부르지 않는다', async () => {
        const { service, writes, storage } = setup();
        writes.findForWithdraw.mockResolvedValue({
          userId: 7n,
          postImageUrls: [],
          profileImageUrl: await put(storage, 'profile-images'),
        });
        vi.spyOn(storage, 'deleteByUrl').mockRejectedValue(
          new Error('연결 끊김'),
        );

        await expect(service.withdraw('octo')).rejects.toThrow('연결 끊김');

        expect(writes.withdraw).not.toHaveBeenCalled();
      });

      // 옛 validateForDelete가 글 이미지 파일을 지운 **뒤**에 프로필 이미지 주소를 검사한다. 그래서 실패해도 글 이미지 파일은 이미 사라져 있다.
      it('프로필 이미지 주소가 비어 있으면 400 U008이고, 그때 글 이미지 파일은 이미 지워졌고 DB는 부르지 않는다', async () => {
        const { service, writes, storage } = setup();
        writes.findForWithdraw.mockResolvedValue({
          userId: 7n,
          postImageUrls: [await put(storage, 'post-images/59')],
          profileImageUrl: '  ',
        });

        await expect(service.withdraw('octo')).rejects.toMatchObject({
          errorCode: ErrorCode.PROFILE_IMAGE_EMPTY,
        });

        expect(storage.files.size).toBe(0);
        expect(writes.withdraw).not.toHaveBeenCalled();
      });

      // 비었는지는 Java의 isBlank(Character.isWhitespace)로 본다. 줄 바꿈 없는 공백(U+00A0)은 Java에서는 공백이 아니라서 비지 않은 주소다.
      it('줄 바꿈 없는 공백(U+00A0)만 있는 주소는 비지 않은 것으로 보고 지우기를 시도한다', async () => {
        const { service, writes, storage } = setup();
        writes.findForWithdraw.mockResolvedValue({
          userId: 7n,
          postImageUrls: [],
          profileImageUrl: ' ',
        });
        const deleteSpy = vi.spyOn(storage, 'deleteByUrl');

        await expect(service.withdraw('octo')).resolves.toBeUndefined();

        expect(deleteSpy).toHaveBeenCalledWith(' ');
        expect(writes.withdraw).toHaveBeenCalledWith(7n);
      });

      // 옛 서버도 파일을 먼저 지우고 DB가 실패하면(예: 자기소개 때문에 외래키에 걸림) 파일만 사라졌다(개선 후보 56번).
      it('DB 삭제가 실패하면 그 오류를 그대로 던지고, 지운 파일은 되돌리지 않는다', async () => {
        const { service, writes, storage } = setup();
        writes.findForWithdraw.mockResolvedValue({
          userId: 7n,
          postImageUrls: [await put(storage, 'post-images/59')],
          profileImageUrl: null,
        });
        writes.withdraw.mockRejectedValue(new Error('외래키 위반'));

        await expect(service.withdraw('octo')).rejects.toThrow('외래키 위반');

        expect(storage.files.size).toBe(0);
      });
    });
  });
});
