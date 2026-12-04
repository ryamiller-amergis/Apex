import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const mockGetSkillConfig = jest.fn();
const mockGetSkillFileBuffer = jest.fn();

jest.mock('../services/projectSettingsService', () => ({
  getSkillConfig: (...args: unknown[]) => mockGetSkillConfig(...args),
}));

jest.mock('../services/skillCatalogFacade', () => {
  const actual = jest.requireActual('../services/skillCatalogFacade');
  return {
    ...actual,
    getSkillFileBuffer: (...args: unknown[]) => mockGetSkillFileBuffer(...args),
  };
});

import {
  PlaybookRepoFileError,
  readPlaybookProjectFile,
  readPlaybookProjectTextFile,
} from '../services/playbookRepoFileService';
import { adoRepositoryTarget } from '../services/skillCatalogFacade';

describe('playbookRepoFileService & cross-project ADO target resolution', () => {
  beforeEach(() => {
    mockGetSkillConfig.mockReset();
    mockGetSkillFileBuffer.mockReset();
  });

  it('splits cross-project ADO skillRepo values into project + repo', () => {
    expect(adoRepositoryTarget('Proposals', 'Department-Harness/harness-proposals')).toEqual({
      project: 'Department-Harness',
      repo: 'harness-proposals',
    });
    expect(adoRepositoryTarget('Apex', 'ai-pilot')).toEqual({
      project: 'Apex',
      repo: 'ai-pilot',
    });
  });

  it('reads absolute filesystem paths directly without hitting skillCatalog', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'playbook-repo-file-'));
    try {
      const filePath = path.join(tmpDir, 'rules.json');
      await fs.writeFile(filePath, '{"categories":[]}', 'utf8');

      const text = await readPlaybookProjectTextFile('Proposals', filePath);
      expect(text).toBe('{"categories":[]}');
      expect(mockGetSkillConfig).not.toHaveBeenCalled();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('fetches repo-relative paths from the project Skill Repository (ADO & GitHub)', async () => {
    const xlsxBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04]); // PK zip signature
    mockGetSkillConfig.mockResolvedValue({
      skillProvider: 'ado',
      skillRepo: 'Department-Harness/harness-proposals',
      skillBranch: 'main',
    });
    mockGetSkillFileBuffer.mockResolvedValue(xlsxBytes);

    const out = await readPlaybookProjectFile('Proposals', 'templates/amergis-bid-scorecard-slg.xlsx');
    expect(out.equals(xlsxBytes)).toBe(true);
    expect(mockGetSkillFileBuffer).toHaveBeenCalledWith(
      'Proposals',
      'Department-Harness/harness-proposals',
      '/templates/amergis-bid-scorecard-slg.xlsx',
      'main',
      'ado',
    );

    mockGetSkillConfig.mockResolvedValue({
      skillProvider: 'github',
      skillRepo: 'amergis/harness-legal',
      skillBranch: 'release',
    });
    mockGetSkillFileBuffer.mockResolvedValue(Buffer.from('{"categories":[]}'));

    const text = await readPlaybookProjectTextFile('Legal', 'checks/contract-rules.json');
    expect(text).toBe('{"categories":[]}');
    expect(mockGetSkillFileBuffer).toHaveBeenLastCalledWith(
      'Legal',
      'amergis/harness-legal',
      'checks/contract-rules.json',
      'release',
      'github',
    );
  });

  it('rejects path traversal and missing project skillRepo configuration', async () => {
    await expect(readPlaybookProjectFile('Proposals', '../secrets.json')).rejects.toThrow(
      PlaybookRepoFileError,
    );

    mockGetSkillConfig.mockResolvedValue(null);
    await expect(readPlaybookProjectFile('Unconfigured', 'checks/rules.json')).rejects.toThrow(
      /no Skill Repository configured/i,
    );
  });
});
