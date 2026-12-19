import React, { useState, useCallback, useEffect } from 'react';
import { IS_BETA_RELEASE } from '../config/release';
import { BrandLogo } from './BrandLogo';
import { FeatureRequestFab } from './FeatureRequestFab';
import { FeatureRequestModal } from './FeatureRequestModal';
import { NotificationBell } from './NotificationBell';
import { QuickLinksMenu } from './QuickLinksMenu';
import { UserMenu } from './UserMenu';
import { useBreakpoint } from '../hooks/useBreakpoint';
import { canAccessMyWork } from '../utils/canAccessMyWork';
import { canAccessBuilds } from '../utils/canAccessBuilds';
import type { ThemeMode } from '../hooks/useAppShell';
import type { ProjectRepoConfigSummary } from '../../shared/types/projectSettings';
import type { WorkItemType } from '../../shared/types/featureRequest';
import { sortByLabel } from '../utils/sortByLabel';
import styles from './AppHeader.module.css';

interface NavItem {
  label: string;
  view: string;
  permission: string | null;
  onNavigate: () => void;
}

interface AppHeaderProps {
  // `playbooks` is here so the shell can render the flag-gated /playbooks view. It is deliberately
  // *not* a MenuItemKey — the header highlights no nav item for it, because it has none.
  currentView: 'home' | 'calendar' | 'planning' | 'cloudcost' | 'backlog' | 'adr' | 'notifications' | 'profile' | 'admin' | 'my-work' | 'standup' | 'standup-manage' | 'standup-summary' | 'feature-requests' | 'ui-lab' | 'qa-lab' | 'ai-cost' | 'design-module' | 'playbooks' | 'skill-library' | 'diagrams' | 'work-board' | 'builds' | 'mcp-servers' | 'brainstorm' | 'prod-support';
  planningTab: string;
  theme: ThemeMode;
  user: {
    name: string;
    email?: string;
  } | null;
  hasUnreadChangelog: boolean;
  can: (key: string) => boolean;
  isInAnyGroup?: (groups: string[]) => boolean;
  menuEnabledViews?: string[];
  isSuperAdmin?: boolean;
  /** True when designs have been shared with the user, who is otherwise not a UI Lab member. */
  hasUiLabShares?: boolean;
  repoConfigs?: ProjectRepoConfigSummary[];
  selectedSkillSettingsId?: string | null;
  onChangeSkillSettings?: (id: string) => void;
  canAccessHome?: boolean;
  onNavigateHome: () => void;
  onNavigateProjects?: () => void;
  /** When true, hide project name, project picker, and repo switcher (restricted users). */
  hideProjectChrome?: boolean;
  onNavigateCalendar: () => void;
  onNavigatePlanning: () => void;
  onNavigateCloudCost: () => void;
  onNavigateBacklog: () => void;
  onNavigateAdr?: () => void;
  onNavigateMyWork?: () => void;
  onNavigateStandup?: () => void;
  onNavigateUiLab?: () => void;
  onNavigateQaLab?: () => void;
  onNavigateFeatureRequests?: () => void;
  onNavigateAiCost?: () => void;
  onNavigateDesignModule?: () => void;
  onNavigateDiagrams?: () => void;
  onNavigateWorkBoard?: () => void;
  workBoardEnabled?: boolean;
  onNavigatePlaybooks?: () => void;
  onNavigateSkillLibrary?: () => void;
  /** Playbooks stays hidden until the production-adapters flag is on for the project. */
  onNavigateBuilds?: () => void;
  /** `build-from-prompt` evaluated for this user and project. */
  buildsEnabled?: boolean;
  onNavigateBrainstorm?: () => void;
  brainstormEnabled?: boolean;
  onNavigateReportIssue?: () => void;
  /** Prod Support stays hidden until the guided cloud-agent flags and the project menu are on. */
  reportIssueEnabled?: boolean;
  onNavigateMcpServers?: () => void;
  mcpServersEnabled?: boolean;
  onNavigateAdmin: () => void;
  onOpenChangelog: () => void;
  onThemeChange: (theme: ThemeMode) => void;
  selectedProject?: string;
  onLogout: () => void;
  onOpenAgentChat?: () => void;
}

type AppHeaderBarProps = Pick<AppHeaderProps,
  'can' | 'theme' | 'user' | 'hasUnreadChangelog' | 'onOpenChangelog' | 'onThemeChange' | 'onLogout' | 'selectedProject'
> & {
  onBrandClick: () => void;
  brandLabel: string;
  brandTitle: string;
  navigationControl?: React.ReactNode;
  projectControls?: React.ReactNode;
  children?: React.ReactNode;
};

/** Shared header for project workspaces and pages that do not use a project. */
export function AppHeaderBar({
  can, theme, user, hasUnreadChangelog, onOpenChangelog, onThemeChange, onLogout,
  selectedProject, onBrandClick, brandLabel, brandTitle, navigationControl, projectControls, children,
}: AppHeaderBarProps) {
  return (
    <header className="app-header">
      <div className="header-main">
        <button
          className="app-brand"
          onClick={onBrandClick}
          type="button"
          aria-label={brandLabel}
          title={brandTitle}
          data-testid="app-header-brand"
        >
          <BrandLogo variant="mark" className="app-brand-mark" beta={IS_BETA_RELEASE} />
          <span className="app-brand-text">
            <span>Apex</span>
            {selectedProject && (
              <>
                <span className="app-brand-separator" aria-hidden="true">·</span>
                <span className="app-brand-project">{selectedProject}</span>
              </>
            )}
            {IS_BETA_RELEASE && <span className="app-brand-beta">BETA</span>}
          </span>
        </button>
        {navigationControl}
      </div>
      <div className="header-controls">
        {projectControls}
        {can('notifications:view') && <NotificationBell />}
        {/* data-testid-exempt — UserMenu owns its menu ids */}
        <UserMenu
          onOpenChangelog={onOpenChangelog}
          onThemeChange={onThemeChange}
          onLogout={onLogout}
          theme={theme}
          user={user}
          hasUnreadChangelog={hasUnreadChangelog}
        />
      </div>
      {children}
    </header>
  );
}

export const AppHeader: React.FC<AppHeaderProps> = ({
  currentView,
  theme,
  user,
  hasUnreadChangelog,
  can,
  isInAnyGroup,
  menuEnabledViews = [],
  isSuperAdmin = false,
  hasUiLabShares = false,
  repoConfigs = [],
  selectedSkillSettingsId,
  onChangeSkillSettings,
  canAccessHome = true,
  onNavigateHome,
  onNavigateProjects,
  hideProjectChrome = false,
  onNavigateCalendar,
  onNavigatePlanning,
  onNavigateCloudCost,
  onNavigateBacklog,
  onNavigateAdr = () => {},
  onNavigateMyWork,
  onNavigateStandup,
  onNavigateUiLab,
  onNavigateQaLab,
  onNavigateFeatureRequests,
  onNavigateAiCost,
  onNavigateDesignModule,
  onNavigateDiagrams,
  onNavigateWorkBoard,
  workBoardEnabled = true,
  onNavigatePlaybooks,
  onNavigateSkillLibrary,
  onNavigateBuilds,
  buildsEnabled = false,
  onNavigateBrainstorm,
  brainstormEnabled = false,
  onNavigateReportIssue,
  reportIssueEnabled = false,
  onNavigateMcpServers,
  mcpServersEnabled = false,
  onNavigateAdmin,
  onOpenChangelog,
  onThemeChange,
  onLogout,
  selectedProject,
  onOpenAgentChat: _onOpenAgentChat,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [workItemType, setWorkItemType] = useState<WorkItemType | null>(null);
  const { isMobile } = useBreakpoint();

  const closeMenu = useCallback(() => setMenuOpen(false), []);

  useEffect(() => {
    if (!menuOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [menuOpen, closeMenu]);

  // Close the mobile drawer when the viewport leaves mobile — adjust during render
  // to avoid a cascading setState-in-effect when the breakpoint flips.
  if (!isMobile && menuOpen) {
    setMenuOpen(false);
  }

  const navItems: NavItem[] = [
    { label: 'Home', view: 'home', permission: null, onNavigate: onNavigateHome },
    { label: 'Calendar', view: 'calendar', permission: 'calendar:view', onNavigate: onNavigateCalendar },
    { label: 'Planning', view: 'planning', permission: 'planning:view', onNavigate: onNavigatePlanning },
    { label: 'Cloud Cost', view: 'cloudcost', permission: 'cost:view', onNavigate: onNavigateCloudCost },
    { label: 'AI Cost Analytics', view: 'ai-cost', permission: 'analytics:ai-cost:view', onNavigate: onNavigateAiCost ?? (() => {}) },
    { label: 'Brainstorm', view: 'brainstorm', permission: 'brainstorm:view', onNavigate: onNavigateBrainstorm ?? (() => {}) },
    { label: 'Prod Support', view: 'prod-support', permission: 'chat:create', onNavigate: onNavigateReportIssue ?? (() => {}) },
    { label: 'Interview', view: 'backlog', permission: 'interviews:view', onNavigate: onNavigateBacklog },
    { label: 'ADR', view: 'adr', permission: 'adr:view', onNavigate: onNavigateAdr },
    { label: 'My Work', view: 'my-work', permission: 'dev-workbench:view', onNavigate: onNavigateMyWork ?? (() => {}) },
    { label: 'Builds', view: 'builds', permission: 'builds:view', onNavigate: onNavigateBuilds ?? (() => {}) },
    { label: 'Standup', view: 'standup', permission: 'standup:participate', onNavigate: onNavigateStandup ?? (() => {}) },
    { label: 'UI Lab', view: 'ui-lab', permission: 'ui-lab:view', onNavigate: onNavigateUiLab ?? (() => {}) },
    { label: 'QA Lab', view: 'qa-lab', permission: 'planning:qa', onNavigate: onNavigateQaLab ?? (() => {}) },
    { label: 'Apex Backlog', view: 'feature-requests', permission: 'feature-requests:view', onNavigate: onNavigateFeatureRequests ?? (() => {}) },
    { label: 'Design Module', view: 'design-module', permission: 'design-module:view', onNavigate: onNavigateDesignModule ?? (() => {}) },
    { label: 'Diagrams', view: 'diagrams', permission: 'diagram:view', onNavigate: onNavigateDiagrams ?? (() => {}) },
    { label: 'Playbooks', view: 'playbooks', permission: 'playbooks:view', onNavigate: onNavigatePlaybooks ?? (() => {}) },
    { label: 'Skill Library', view: 'skill-library', permission: 'skills:view', onNavigate: onNavigateSkillLibrary ?? (() => {}) },
    { label: 'MCP Servers', view: 'mcp-servers', permission: 'mcp-servers:view', onNavigate: onNavigateMcpServers ?? (() => {}) },
    { label: 'Work Board', view: 'work-board', permission: 'work-board:view', onNavigate: onNavigateWorkBoard ?? (() => {}) },
    { label: 'Admin', view: 'admin', permission: 'admin:roles', onNavigate: onNavigateAdmin },
  ];

  const visibleNavItems = navItems.filter((item) => {
    if (item.view === 'home') return canAccessHome;
    if (item.view === 'admin') return can('admin:roles');
    if (item.view === 'my-work') {
      return canAccessMyWork({ can, isSuperAdmin, isInAnyGroup, enabledViews: menuEnabledViews });
    }
    if (item.view === 'standup') {
      if (!isSuperAdmin && !menuEnabledViews.includes('standup')) return false;
      if (!isSuperAdmin && !can('standup:participate')) return false;
      return true;
    }
    if (item.view === 'feature-requests') {
      if (!isSuperAdmin && !menuEnabledViews.includes('feature-requests')) return false;
      if (!isSuperAdmin && !can('feature-requests:view')) return false;
      return true;
    }
    if (item.view === 'work-board') {
      if (!workBoardEnabled) return false;
      if (!isSuperAdmin && !menuEnabledViews.includes('work-board')) return false;
      return isSuperAdmin || can('work-board:view');
    }
    if (item.view === 'builds') {
      return canAccessBuilds({ can, isSuperAdmin, enabledViews: menuEnabledViews, flagEnabled: buildsEnabled });
    }
    if (item.view === 'brainstorm') {
      if (!brainstormEnabled || !menuEnabledViews.includes('brainstorm')) return false;
      return isSuperAdmin || can('brainstorm:view');
    }
    if (item.view === 'prod-support') {
      if (!reportIssueEnabled || !menuEnabledViews.includes('prod-support')) return false;
      return isSuperAdmin || can('chat:create');
    }
    if (item.view === 'playbooks') {
      return menuEnabledViews.includes('playbooks') && can('playbooks:view');
    }
    if (item.view === 'skill-library') {
      return menuEnabledViews.includes('playbooks') && (can('skills:view') || can('skills:manage'));
    }
    if (item.view === 'mcp-servers') {
      if (!mcpServersEnabled) return false;
      if (!menuEnabledViews.includes('mcp-servers')) return false;
      return isSuperAdmin || can('mcp-servers:view');
    }
    if (item.view === 'ui-lab') {
      if (!isSuperAdmin && !menuEnabledViews.includes('ui-lab')) return false;
      if (!isSuperAdmin && !can('ui-lab:view')) return false;
      return isSuperAdmin || (isInAnyGroup?.(['UI/UX']) ?? false) || hasUiLabShares;
    }
    if (!isSuperAdmin && !menuEnabledViews.includes(item.view)) return false;
    if (!isSuperAdmin && item.permission !== null && !can(item.permission)) return false;
    return true;
  });

  const handleMobileNavClick = (onNavigate: () => void) => {
    onNavigate();
    closeMenu();
  };

  return (
    <AppHeaderBar
      can={can}
      theme={theme}
      user={user}
      hasUnreadChangelog={hasUnreadChangelog}
      onOpenChangelog={onOpenChangelog}
      onThemeChange={onThemeChange}
      onLogout={onLogout}
      selectedProject={hideProjectChrome ? undefined : selectedProject}
      onBrandClick={hideProjectChrome ? onNavigateHome : (onNavigateProjects ?? onNavigateHome)}
      brandLabel={
        hideProjectChrome
          ? 'Apex home'
          : selectedProject
            ? `Select an Apex project (current: ${selectedProject})`
            : 'Select an Apex project'
      }
      brandTitle={hideProjectChrome ? 'Apex' : 'Select project'}
      navigationControl={isMobile && (
        <button
          className={styles['hamburger-btn']}
          onClick={() => setMenuOpen(true)}
          type="button"
          aria-label="Open navigation menu"
          aria-expanded={menuOpen}
          {...{ 'data-testid': 'app-header-hamburger' }}
        >
          <span className={styles['hamburger-icon']} aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
        </button>
      )}
      projectControls={(
        <>
          {!hideProjectChrome && repoConfigs.length > 1 && onChangeSkillSettings && (
            <div className={styles['repo-switcher-group']}>
              <span className={styles['repo-switcher-label']}>Repo Project -</span>
              <select
                className={styles['repo-switcher']}
                value={selectedSkillSettingsId ?? ''}
                onChange={(e) => onChangeSkillSettings(e.target.value)}
                {...{ 'data-testid': 'app-header-repo-switcher' }}
              >
                {sortByLabel(repoConfigs, (cfg) => cfg.friendlyName).map((cfg) => (
                  <option key={cfg.id} value={cfg.id}>
                    {cfg.friendlyName}
                  </option>
                ))}
              </select>
            </div>
          )}
          <QuickLinksMenu
            project={selectedProject}
            hidden={hideProjectChrome}
            canManage={can('quick-links:manage')}
            canOpenSettings={can('quick-links:manage') && can('admin:roles')}
            canAddPersonal={can('quick-links:personal')}
            data-testid="app-header-quick-links"
          />
        </>
      )}
    >
      {isMobile && (
        <>
          <div
            className={`${styles['mobile-nav-overlay']} ${menuOpen ? styles['open'] : ''}`}
            onClick={closeMenu}
            aria-hidden="true"
            // data-testid-exempt — decorative dismiss overlay; close control is the explicit button
          />
          <nav
            className={`${styles['mobile-nav']} ${menuOpen ? styles['open'] : ''}`}
            aria-label="Mobile navigation"
          >
            <div className={styles['mobile-nav-header']}>
              <BrandLogo variant="mark" className="app-brand-mark" beta={IS_BETA_RELEASE} />
              <button
                className={styles['close-btn']}
                onClick={closeMenu}
                type="button"
                aria-label="Close navigation menu"
                {...{ 'data-testid': 'app-header-mobile-nav-close' }}
              >
                &#x2715;
              </button>
            </div>
            <div className={styles['mobile-nav-items']}>
              {visibleNavItems.map((item) => (
                <button
                  key={item.view}
                  className={`${styles['mobile-nav-item']} ${currentView === item.view ? styles['active'] : ''}`}
                  onClick={() => handleMobileNavClick(item.onNavigate)}
                  type="button"
                  {...{ 'data-testid': `app-header-mobile-nav-${item.view}` }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </nav>
        </>
      )}

      {selectedProject && (
        <FeatureRequestFab
          onSubmit={setWorkItemType}
          projectId={selectedProject}
          canSubmitWorkItems={can('feature-requests:submit')}
          {...{ 'data-testid': 'apex-feature-request-fab' }}
        />
      )}

      {workItemType && selectedProject && (
        // data-testid-exempt — FAB submissions always target the Apex project (platform triage queue)
        <FeatureRequestModal
          selectedProject="Apex"
          type={workItemType}
          onClose={() => setWorkItemType(null)}
        />
      )}
    </AppHeaderBar>
  );
};
