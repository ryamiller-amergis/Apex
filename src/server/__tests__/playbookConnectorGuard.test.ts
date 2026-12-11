import { findUngatedLeavesApexSteps } from '../services/playbookGuardService';
import { connectorConfigWrites } from '../../shared/types/playbookConnectors';
import type { PlaybookGraph } from '../../shared/types/playbook';

function graph(integration: string, operation: string, withGate: boolean): PlaybookGraph {
  const connector = {
    id: 'act',
    stepType: 'connector',
    config: { integration, operation },
  };
  return withGate
    ? {
      nodes: [
        { id: 'gate', stepType: 'approval-gate', config: { subject: 'ok?' } },
        connector,
      ],
      edges: [{ from: 'gate', to: 'act' }],
    }
    : { nodes: [connector], edges: [] };
}

describe('connector write operations and the approval gate', () => {
  it.each([
    ['azure-devops', 'create-work-item'],
    ['azure-devops', 'rest-write'],
    ['github', 'create-pull-request'],
    ['github', 'update-pull-request'],
    ['github', 'create-issue'],
    ['github', 'create-issue-set'],
    ['github', 'update-issue'],
    ['github', 'post-comment'],
    ['github', 'dispatch-workflow'],
    ['github', 'create-release'],
    ['github', 'rest-write'],
  ])('requires a gate upstream of %s/%s and accepts it behind a gate', (integration, operation) => {
    expect(findUngatedLeavesApexSteps(graph(integration, operation, false))).toEqual(['act']);
    expect(findUngatedLeavesApexSteps(graph(integration, operation, true))).toEqual([]);
  });

  it.each([
    ['azure-devops', 'list-branches'],
    ['azure-devops', 'list-pull-requests'],
    ['github', 'list-repositories'],
    ['github', 'get-file'],
    ['github', 'list-pull-requests'],
    ['github', 'list-workflow-runs'],
    ['github', 'rest-get'],
  ])('does not ask read operation %s/%s for a gate', (integration, operation) => {
    expect(findUngatedLeavesApexSteps(graph(integration, operation, false))).toEqual([]);
  });
});

describe('connectorConfigWrites', () => {
  const catalog = [{
    id: 'demo',
    label: 'Demo',
    description: '',
    operations: [
      { id: 'look', label: 'Look', description: '', access: 'read' as const, fields: [] },
      { id: 'change', label: 'Change', description: '', access: 'write' as const, fields: [] },
    ],
  }];

  it('is true only for a write operation named in the catalog', () => {
    expect(connectorConfigWrites({ integration: 'demo', operation: 'change' }, catalog)).toBe(true);
    expect(connectorConfigWrites({ integration: 'demo', operation: 'look' }, catalog)).toBe(false);
  });

  it('is false for an unknown integration, an unknown operation, or no config', () => {
    expect(connectorConfigWrites({ integration: 'other', operation: 'change' }, catalog)).toBe(false);
    expect(connectorConfigWrites({ integration: 'demo', operation: 'gone' }, catalog)).toBe(false);
    expect(connectorConfigWrites(undefined, catalog)).toBe(false);
  });
});
