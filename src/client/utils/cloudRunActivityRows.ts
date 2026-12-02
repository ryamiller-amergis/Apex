import type { CloudAgentActivityEvent } from '../../shared/types/devWorkbench';

export type CloudRunToolStatus = NonNullable<CloudAgentActivityEvent['status']>;

export interface CloudRunToolCall {
  key: string;
  name: string;
  status: CloudRunToolStatus;
}

export type CloudRunActivityRow =
  | { type: 'event'; event: CloudAgentActivityEvent }
  | { type: 'tools'; id: string; tools: CloudRunToolCall[] };

/** Tool event ids end with the call status, so every update for one call shares the prefix. */
function toolCallKey(event: CloudAgentActivityEvent): string {
  const cut = event.id.lastIndexOf(':');
  return cut > 0 ? event.id.slice(0, cut) : event.id;
}

/**
 * One row per tool call instead of one per status update, and back-to-back
 * tool calls share a row so the agent's thinking and replies stay readable.
 */
export function toCloudRunActivityRows(
  events: readonly CloudAgentActivityEvent[],
): CloudRunActivityRow[] {
  const rows: CloudRunActivityRow[] = [];
  const callsByKey = new Map<string, CloudRunToolCall>();
  for (const event of events) {
    if (event.kind !== 'tool') {
      rows.push({ type: 'event', event });
      continue;
    }
    const key = toolCallKey(event);
    const status = event.status ?? 'running';
    const known = callsByKey.get(key);
    if (known) {
      if (status !== 'running') known.status = status;
      continue;
    }
    const call: CloudRunToolCall = { key, name: event.title || 'Tool', status };
    callsByKey.set(key, call);
    const last = rows[rows.length - 1];
    if (last?.type === 'tools') {
      last.tools.push(call);
    } else {
      rows.push({ type: 'tools', id: key, tools: [call] });
    }
  }
  return rows;
}

export function toolGroupStatus(tools: readonly CloudRunToolCall[]): CloudRunToolStatus {
  if (tools.some((tool) => tool.status === 'failed')) return 'failed';
  if (tools.some((tool) => tool.status === 'running')) return 'running';
  if (tools.some((tool) => tool.status === 'cancelled')) return 'cancelled';
  return 'completed';
}

export function toolGroupLabel(tools: readonly CloudRunToolCall[]): string {
  const counts = new Map<string, number>();
  for (const tool of tools) counts.set(tool.name, (counts.get(tool.name) ?? 0) + 1);
  return [...counts]
    .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
    .join(' · ');
}
