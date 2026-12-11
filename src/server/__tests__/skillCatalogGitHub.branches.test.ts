import { listBranches } from '../services/skillCatalogGitHub';

describe('GitHub branch choices', () => {
  const token = process.env.GITHUB_TOKEN;
  beforeEach(() => { process.env.GITHUB_TOKEN = 'test-token'; });
  afterEach(() => {
    jest.restoreAllMocks();
    if (token === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = token;
  });

  it('includes the default branch and other branches beyond the first 100', async () => {
    const first = Array.from({ length: 100 }, (_, i) => ({ name: `feature/${i}` }));
    const fetch = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(Response.json([...first.slice(-1), { name: 'main' }, { name: 'release/v2' }]))
      .mockResolvedValueOnce(Response.json([{ name: 'Apex', default_branch: 'main' }]));

    const result = await listBranches('Apex', 'branch-test-org');
    expect(result[0]).toBe('main');
    expect(result).toHaveLength(102);
    expect(result).toContain('release/v2');
    expect(fetch.mock.calls.slice(0, 2).map(([url]) => String(url))).toEqual([1, 2].map(page =>
      `https://api.github.com/repos/branch-test-org/Apex/branches?per_page=100&page=${page}`));
  });
});
