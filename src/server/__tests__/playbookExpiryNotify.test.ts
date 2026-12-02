const selectQueue: unknown[][] = [];
jest.mock('../db/drizzle', () => {
  const selectChain = () => {
    const next = () => Promise.resolve(selectQueue.shift() ?? []);
    const chain: Record<string, unknown> = {};
    for (const name of ['from', 'innerJoin', 'where']) chain[name] = () => chain;
    chain.limit = () => next();
    chain.then = (resolve: (rows: unknown) => unknown, reject: (error: unknown) => unknown) =>
      next().then(resolve, reject);
    return chain;
  };
  return { db: { select: () => selectChain() } };
});
const createNotification = jest.fn();
jest.mock('../services/notificationService', () => ({
  createNotification: (...a: unknown[]) => createNotification(...a),
}));

import { notifyPlaybookRunExpired } from '../services/playbookExpiryNotifyService';

const RUN = {
  initiatorUserId: 'initiator',
  name: 'Production incident',
  graph: { nodes: [{ id: 'approve-fix', stepType: 'approval-gate', title: 'Approve the fix' }], edges: [] },
};

beforeEach(() => {
  jest.clearAllMocks();
  selectQueue.length = 0;
  createNotification.mockResolvedValue({});
});

describe('notifyPlaybookRunExpired', () => {
  it('tells the initiator and every approver who had not decided a gate', async () => {
    selectQueue.push([RUN], [{ userId: 'lead-1' }, { userId: 'initiator' }]);

    await notifyPlaybookRunExpired({ runId: 'run-1', stepRunId: 'gate-1', stepId: 'approve-fix', isGate: true });

    expect(createNotification.mock.calls.map((call) => call[0]).sort()).toEqual(['initiator', 'lead-1']);
    expect(createNotification).toHaveBeenCalledWith(
      'lead-1',
      expect.objectContaining({
        title: 'Playbook run expired: Production incident',
        body: expect.stringContaining('No one decided "Approve the fix"'),
        link: '/playbooks/runs/run-1',
      }),
      { dedupeKey: 'playbook-expired:run-1:lead-1' },
    );
  });

  it('tells only the initiator about any other step, naming a loop step by its node', async () => {
    selectQueue.push([{ ...RUN, graph: { nodes: [{ id: 'fix', stepType: 'cloud-agent' }], edges: [] } }]);

    await notifyPlaybookRunExpired({ runId: 'run-1', stepRunId: 's-1', stepId: 'fix#2', isGate: false });

    expect(createNotification).toHaveBeenCalledTimes(1);
    expect(createNotification).toHaveBeenCalledWith(
      'initiator',
      expect.objectContaining({ body: expect.stringContaining('"fix" did not finish before its deadline') }),
      expect.anything(),
    );
  });

  it('does nothing when the run is gone', async () => {
    selectQueue.push([]);

    await notifyPlaybookRunExpired({ runId: 'run-1', stepRunId: 's-1', stepId: 'fix', isGate: false });

    expect(createNotification).not.toHaveBeenCalled();
  });
});
