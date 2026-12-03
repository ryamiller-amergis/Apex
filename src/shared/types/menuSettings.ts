export type MenuItemKey =
  | 'calendar'
  | 'planning'
  | 'cloudcost'
  | 'backlog'
  | 'adr'
  | 'my-work'
  | 'standup'
  | 'ui-lab'
  | 'qa-lab'
  | 'feature-requests'
  | 'ai-cost'
  | 'design-module'
  | 'diagrams'
  | 'work-board'
  | 'playbooks'
  | 'learning-harness'
  | 'builds'
  | 'mcp-servers'
  | 'brainstorm'
  | 'prod-support';

export const CONFIGURABLE_MENU_ITEMS: { key: MenuItemKey; label: string }[] = [
  { key: 'calendar', label: 'Calendar' },
  { key: 'planning', label: 'Planning' },
  { key: 'cloudcost', label: 'Cloud Cost' },
  { key: 'backlog', label: 'Interview' },
  { key: 'adr', label: 'ADR' },
  { key: 'my-work', label: 'My Work' },
  { key: 'standup', label: 'Standup' },
  { key: 'ui-lab', label: 'UI Lab' },
  { key: 'qa-lab', label: 'QA Lab' },
  { key: 'feature-requests', label: 'Apex Backlog' },
  { key: 'ai-cost', label: 'AI Cost Analytics' },
  { key: 'design-module', label: 'Design Module' },
  { key: 'diagrams', label: 'Diagrams' },
  { key: 'work-board', label: 'Work Board' },
  { key: 'playbooks', label: 'Playbooks' },
  { key: 'learning-harness', label: 'Learning Harness' },
  { key: 'builds', label: 'Builds' },
  { key: 'mcp-servers', label: 'MCP Servers' },
  { key: 'brainstorm', label: 'Brainstorm' },
  { key: 'prod-support', label: 'Prod Support' },
];

/** All configurable menu keys (includes opt-in-only keys such as Diagrams). */
export const ALL_MENU_VIEWS: MenuItemKey[] = CONFIGURABLE_MENU_ITEMS.map((item) => item.key);

/**
 * Default enabled views when a project has no explicit menu config row.
 * Diagrams, Builds and MCP Servers are opt-in and must not appear here.
 */
export const DEFAULT_ENABLED_MENU_VIEWS: MenuItemKey[] = ALL_MENU_VIEWS.filter(
  (key) => key !== 'diagrams' && key !== 'builds' && key !== 'mcp-servers',
);

export interface ProjectMenuConfig {
  project: string;
  enabledViews: MenuItemKey[];
  updatedBy?: string | null;
}

export interface UpsertProjectMenuConfigRequest {
  enabledViews: MenuItemKey[];
}
