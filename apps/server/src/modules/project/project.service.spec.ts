import { createReadCache } from '../../../test/support/fake-redis.js';
import type {
  ProjectRepository,
  ProjectSummary,
} from './project.repository.js';
import { ProjectService, toSnippet } from './project.service.js';

function setup(rows: ProjectSummary[]) {
  const repo = { findProjectPage: vi.fn().mockResolvedValue(rows) };
  // 캐시는 가짜 Redis 위의 진짜 ReadCache다. 시험마다 새로 만든다.
  const { redis, cache } = createReadCache();
  return {
    repo,
    redis,
    service: new ProjectService(repo as unknown as ProjectRepository, cache),
  };
}

const project = (id: number, description: string): ProjectSummary => ({
  id,
  title: `프로젝트${id}`,
  description,
  thumbnailUrl: null,
});

describe('toSnippet (옛 makeSnippet(description, 100))', () => {
  it('100자 이하면 그대로다', () => {
    expect(toSnippet('')).toBe('');
    expect(toSnippet('가'.repeat(100))).toBe('가'.repeat(100));
  });

  it('100자를 넘으면 앞 100자에 …를 붙인다', () => {
    expect(toSnippet('가'.repeat(101))).toBe(`${'가'.repeat(100)}…`);
  });
});

describe('ProjectService', () => {
  it('설명을 요약으로 바꾸고 썸네일 null은 그대로 둔다', async () => {
    const { service } = setup([project(1, '짧은 설명')]);
    expect(await service.getAllProjects({ page: 0, size: 20 })).toEqual([
      { id: 1, title: '프로젝트1', snippet: '짧은 설명', thumbnailUrl: null },
    ]);
  });

  it('같은 쪽은 캐시에서 준다', async () => {
    const { service, repo } = setup([project(1, '설명')]);
    await service.getAllProjects({ page: 0, size: 20 });
    await service.getAllProjects({ page: 0, size: 20 });
    expect(repo.findProjectPage).toHaveBeenCalledTimes(1);
  });

  it('빈 목록은 캐시에 넣지 않는다(옛 unless)', async () => {
    const { service, repo } = setup([]);
    await service.getAllProjects({ page: 5, size: 20 });
    await service.getAllProjects({ page: 5, size: 20 });
    expect(repo.findProjectPage).toHaveBeenCalledTimes(2);
  });
});
