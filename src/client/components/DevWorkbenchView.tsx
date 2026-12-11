import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAppShell } from '../hooks/useAppShell';
import {
  useActiveSessions,
  useAssignedBacklog,
  useAssignedWorkItems,
  useCloseDevSession,
  useCompleteFeature,
  useCloudAgentActivityStream,
  useCloudAgentRun,
  useCloudAgentRunHistory,
  useDevSession,
  useCancelCloudAgentRun,
  useCloudAgentLaunchOptions,
  useStartCloudAgentRun,
  useStartLocalFeature,
  useSteerCloudAgentRun,
  type CloudAgentSteerOutcome,
} from '../hooks/useDevWorkbench';
import { useFeatureFlag, useFeatureFlags } from '../hooks/useFeatureFlags';
import { CLOUD_AGENT_GUIDED_LAUNCH_FLAG, MY_WORK_CLOUD_AGENT_FLAG } from '../../shared/types/featureFlags';
import { CloudAgentLaunchDialog } from './CloudAgentLaunchDialog';
import { useApexBacklogFeatures } from '../hooks/useApexBacklog';
import { useAssignedBoardItems } from '../hooks/useApexWorkItems';
import type { ApexWorkItem } from '../../shared/types/apexWorkItem';
import type { FeatureRequest } from '../../shared/types/featureRequest';
import { STATUS_META } from '../../shared/types/apexWorkItem';
import type {
  AssignedWorkItem,
  BacklogFeatureItem,
  ActiveDevSession,
  ApexBacklogGroup,
  CloudAgentActivityEvent,
  CloudAgentRunSummary,
} from '../../shared/types/devWorkbench';
import { isAppNativeRequirementsProject } from '../../shared/types/devWorkbench';
import {
  computeFeatureWorkStatus,
  formatMyWorkStatusLabel,
  rollupWorkStatus,
  type MyWorkStatus,
} from '../../shared/utils/myWorkStatus';
import FeatureContextModal from './FeatureContextModal';
import { MyWorkItemChatPanel } from './MyWorkItemChatPanel';
import WorkItemContextModal from './WorkItemContextModal';
import StartLocalDevModal, { type StartLocalDevTarget } from './StartLocalDevModal';
import { LeftoverWorkList } from './LeftoverWorkList';
import { CurrentRunChecksSummary } from './CurrentRunChecksSummary';
import OpenBranchLocallyModal from './OpenBranchLocallyModal';
import { isSafeBranchName } from '../utils/localBranchPrompt';
import { copyToClipboard } from '../utils/clipboard';
import { CloudAgentContextSection } from './CloudAgentContextSection';
import {
  toCloudRunActivityRows,
  toolGroupLabel,
  toolGroupStatus,
  type CloudRunToolCall,
  type CloudRunToolStatus,
} from '../utils/cloudRunActivityRows';
import {
  isInterviewableWorkItemType,
  toFeatureRequestInterviewPrefill,
} from '../utils/featureRequestInterview';
import styles from './DevWorkbenchView.module.css';

const formatBacklogLabel = (value: string) =>
  value
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');

const AssignedBacklogSection: React.FC<{ project: string }> = ({ project }) => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { can, isInAnyGroup, permissionsLoaded } = useAppShell();
  const { data: items, isLoading, error } = useAssignedBacklog(project);
  const [selectedItem, setSelectedItem] = useState<FeatureRequest | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const handledDeepLinkRef = useRef<string | null>(null);
  const deepLinkId =
    searchParams.get('section') === 'backlog' ? searchParams.get('itemId') : null;
  const canStartInterview =
    permissionsLoaded
    && can('interviews:manage')
    && isInAnyGroup(['BA', 'Manager', 'Product-Owner']);

  const openInterview = (item: FeatureRequest) => {
    if (item.interviewId) {
      navigate(`/backlog/interview/${item.interviewId}`);
      return;
    }
    navigate('/backlog/interview/new', {
      state: { featureRequest: toFeatureRequestInterviewPrefill(item) },
    });
  };

  useEffect(() => {
    if (!deepLinkId) {
      handledDeepLinkRef.current = null;
      return;
    }
    // Wait for a resolved list. Loading and query errors leave `items` undefined,
    // and those must not be treated as "item no longer available."
    if (items === undefined || handledDeepLinkRef.current === deepLinkId) return;
    handledDeepLinkRef.current = deepLinkId;
    const match = items.find((item) => item.id === deepLinkId);
    if (match) {
      sectionRef.current?.scrollIntoView({ block: 'start' });
      setSelectedItem(match);
    } else {
      setToastMessage('This assigned backlog item is no longer available.');
    }
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('section');
      next.delete('itemId');
      return next;
    }, { replace: true });
  }, [deepLinkId, items, setSearchParams]);

  return (
    <>
      <section
        ref={sectionRef}
        className={styles.section}
        aria-labelledby="assigned-backlog-heading"
        {...{ 'data-testid': 'my-work-assigned-backlog-section' }}
      >
        <div className={styles['section-header']}>
          <h2 id="assigned-backlog-heading">Assigned Backlog</h2>
          <p>Apex Backlog items assigned to you</p>
        </div>
        {isLoading && <div className={styles.loading}>Loading assigned backlog…</div>}
        {error && <div className={styles.error}>Failed to load assigned backlog: {error.message}</div>}
        {!isLoading && !error && (!items || items.length === 0) && (
          <div
            className={styles['section-empty']}
            {...{ 'data-testid': 'my-work-assigned-backlog-empty' }}
          >
            No Apex Backlog items assigned to you.
          </div>
        )}
        {!!items?.length && (
          <div className={styles.list} {...{ 'data-testid': 'my-work-assigned-backlog-list' }}>
            {items.map((item) => {
              const interviewable = isInterviewableWorkItemType(item.type);
              const showInterview = interviewable && (!!item.interviewId || canStartInterview);
              return (
                <div
                  key={item.id}
                  className={styles.item}
                  {...{ 'data-testid': `my-work-assigned-backlog-row-${item.id}` }}
                >
                  <div className={styles['item-info']}>
                    <span className={styles['item-title']}>{item.title}</span>
                    <div className={styles['item-meta']}>
                      <span className={styles.badge}>{formatBacklogLabel(item.type)}</span>
                      <span className={styles.badge}>{formatBacklogLabel(item.status)}</span>
                      {item.teamPriority && (
                        <span className={styles.badge}>
                          Priority: {formatBacklogLabel(item.teamPriority)}
                        </span>
                      )}
                    </div>
                    <p className={styles['assigned-request']}>{item.request}</p>
                  </div>
                  <div className={styles['item-actions']}>
                    <button
                      type="button"
                      className={styles['assigned-view-btn']}
                      onClick={() => setSelectedItem(item)}
                      {...{ 'data-testid': `my-work-assigned-backlog-view-context-${item.id}` }}
                    >
                      View Context
                    </button>
                    {showInterview && (
                      <button
                        type="button"
                        className={styles['assigned-interview-btn']}
                        onClick={() => openInterview(item)}
                        {...{ 'data-testid': `my-work-assigned-backlog-interview-${item.id}` }}
                      >
                        {item.interviewId ? 'Open Interview' : 'Start Interview'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {toastMessage && (
        <div
          className={styles.toast}
          role="alert"
          {...{ 'data-testid': 'my-work-assigned-backlog-toast' }}
        >
          {toastMessage}
        </div>
      )}

      {selectedItem && (
        // data-testid-exempt — FeatureContextModal root already sets data-testid
        <FeatureContextModal
          project={project}
          viewMode="intake"
          intakeItem={selectedItem}
          onClose={() => setSelectedItem(null)}
        />
      )}
    </>
  );
};

const BoardAssignedSection: React.FC<{ project: string }> = ({ project }) => {
  const navigate = useNavigate();
  const { data: boardItems, isLoading, error } = useAssignedBoardItems(project);

  return (
    <section
      className={styles.section}
      aria-labelledby="board-assigned-heading"
      {...{ 'data-testid': 'my-work-board-assigned-section' }}
    >
      <div className={styles['section-header']}>
        <h2 id="board-assigned-heading">Work Board assignments</h2>
        <p>Items you own on the Work Board</p>
      </div>
      {isLoading && <div className={styles.loading}>Loading board items…</div>}
      {error && <div className={styles.error}>Failed to load board items: {error.message}</div>}
      {!isLoading && !error && (!boardItems || boardItems.length === 0) && (
        <div className={styles['section-empty']} {...{ 'data-testid': 'my-work-board-assigned-empty' }}>
          No Work Board items assigned to you.
        </div>
      )}
      {!!boardItems?.length && (
        <div className={styles.list} {...{ 'data-testid': 'my-work-board-assigned-list' }}>
          {boardItems.map((item: ApexWorkItem) => (
            <div key={item.id} className={styles.item}>
              <div className={styles['item-info']}>
                <span className={styles['item-title']}>{item.title}</span>
                <div className={styles['item-meta']}>
                  <span className={styles['item-id']}>APX-{item.itemNumber}</span>
                  <span className={styles.badge}>{item.type}</span>
                  <span className={styles.badge}>
                    {STATUS_META[item.status]?.label ?? item.status}
                  </span>
                </div>
              </div>
              <div className={styles['item-actions']}>
                <button
                  type="button"
                  className={styles['view-context-btn']}
                  onClick={() => navigate(`/work-board?item=${encodeURIComponent(item.id)}`)}
                  {...{ 'data-testid': `my-work-board-item-link-${item.itemNumber}` }}
                >
                  Open on board
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};

const TIMED_OUT_REASONS = new Set(['queue_ttl', 'cloud_agent_timeout']);

function cloudRunStatusText(run: CloudAgentRunSummary): string {
  switch (run.status) {
    case 'queued':
    case 'dispatched':
      return 'Starting';
    case 'running':
      return 'Running';
    case 'completed':
      // A run without a PR is still terminal; CurrentRunChecksSummary owns that copy.
      return run.finishedWithoutPr ? 'Finished' : 'Completed';
    case 'failed':
      return run.terminalReason && TIMED_OUT_REASONS.has(run.terminalReason)
        ? 'Timed out'
        : 'Failed';
    case 'cancelled':
      return 'Cancelled';
  }
}

/**
 * Host-agnostic PR lifecycle label for the row (PBI-007 AC-0 / AC-2). Returns
 * null when there is nothing to say, so `none` renders no text at all. The label
 * carries the meaning on its own — no color-only status (accessibility NFR).
 */
function prStatusText(run: CloudAgentRunSummary): string | null {
  if (!run.prUrl) return null;
  switch (run.prStatus) {
    case 'open':
      return 'Open';
    case 'abandoned':
      return 'Abandoned';
    case 'merged':
      return 'Merged';
    case 'none':
      return null;
  }
}

const DEFAULT_RUN_DRAWER_WIDTH = 440;
const MIN_RUN_DRAWER_WIDTH = 360;
const MAX_RUN_DRAWER_WIDTH = 1100;
const RUN_DRAWER_WIDTH_KEY = 'my-work.cloud-run-drawer-width';

type CloudRunDrawerTab = 'activity' | 'context' | 'details';

const CLOUD_RUN_DRAWER_TABS: ReadonlyArray<{ id: CloudRunDrawerTab; label: string }> = [
  { id: 'activity', label: 'Activity' },
  { id: 'context', label: 'Context' },
  { id: 'details', label: 'Details' },
];

function readStoredRunDrawerWidth(): number {
  const stored = Number(window.localStorage.getItem(RUN_DRAWER_WIDTH_KEY));
  if (!Number.isFinite(stored) || stored <= 0) return DEFAULT_RUN_DRAWER_WIDTH;
  return Math.min(MAX_RUN_DRAWER_WIDTH, Math.max(MIN_RUN_DRAWER_WIDTH, stored));
}

interface CloudRunDrawerProps {
  item: AssignedWorkItem;
  run: CloudAgentRunSummary;
  sessionId: string | null;
  isLive: boolean;
  onClose: () => void;
  /** Sends a follow-up to the cloud agent of the chosen earlier run. */
  onContinueRun: (runId: string) => void;
  continuePending: boolean;
  'data-testid'?: string;
}

const LIVE_RUN_STATUSES: ReadonlyArray<CloudAgentRunSummary['status']> = ['queued', 'dispatched', 'running'];

const CopyableId: React.FC<{
  label: string;
  value: string;
  testId: string;
}> = ({ label, value, testId }) => {
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
  }, []);

  const handleCopy = () => {
    copyToClipboard(value);
    setCopied(true);
    if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
    resetTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      resetTimerRef.current = null;
    }, 2000);
  };

  return (
    <div className={styles['copyable-cell']}>
      <span>{label}</span>
      {copied ? (
        <span className={styles['copied-flag']} role="status">
          Copied
        </span>
      ) : null}
      <div className={styles['copyable-id']}>
        <code title={value}>{value}</code>
        <button
          type="button"
          className={styles['copy-id-btn']}
          onClick={handleCopy}
          aria-label={copied ? `${label} copied` : `Copy ${label}`}
          title={copied ? 'Copied' : `Copy ${label}`}
          data-copied={copied ? 'true' : undefined}
          {...{ 'data-testid': testId }}
        >
          {copied ? (
            <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M20 6 9 17l-5-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          ) : (
            <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
              <rect
                x="9"
                y="9"
                width="11"
                height="11"
                rx="2"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              />
              <path
                d="M5 15V5a2 2 0 0 1 2-2h8"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
          )}
        </button>
      </div>
    </div>
  );
};

const TOOL_STATUS_TEXT: Record<CloudRunToolStatus, string> = {
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

const CloudRunToolRow: React.FC<{ name: string; status: CloudRunToolStatus }> = ({ name, status }) => (
  <>
    <i aria-hidden="true" />
    <span className={styles['run-activity-tool-name']}>{name}</span>
    <span className={styles['run-activity-tool-status']}>{TOOL_STATUS_TEXT[status]}</span>
  </>
);

const CloudRunToolGroup: React.FC<{ tools: CloudRunToolCall[] }> = ({ tools }) => {
  const status = toolGroupStatus(tools);
  if (tools.length === 1) {
    return (
      <div className={styles['run-activity-tool']} data-status={status}>
        <CloudRunToolRow name={tools[0].name} status={status} />
      </div>
    );
  }
  return (
    <details className={styles['run-activity-tools']}>
      <summary className={styles['run-activity-tool']} data-status={status}>
        <CloudRunToolRow name={toolGroupLabel(tools)} status={status} />
      </summary>
      <ul>
        {tools.map((tool) => (
          <li key={tool.key} className={styles['run-activity-tool']} data-status={tool.status}>
            <CloudRunToolRow name={tool.name} status={tool.status} />
          </li>
        ))}
      </ul>
    </details>
  );
};

const CloudRunActivityFeed: React.FC<{
  events: CloudAgentActivityEvent[];
  empty: { title: string; detail: string };
}> = ({ events, empty }) => {
  const rows = useMemo(() => toCloudRunActivityRows(events), [events]);

  if (rows.length === 0) {
    return (
      <div className={styles['run-activity-event']}>
        <i aria-hidden="true" />
        <div>
          <strong>{empty.title}</strong>
          {empty.detail ? <span>{empty.detail}</span> : null}
        </div>
      </div>
    );
  }

  return (
    <>
      {rows.map((row) => (row.type === 'tools' ? (
        <CloudRunToolGroup key={row.id} tools={row.tools} />
      ) : (
        <div
          key={row.event.id}
          className={styles['run-activity-event']}
          data-kind={row.event.kind}
          data-status={row.event.status}
        >
          <i aria-hidden="true" />
          <div>
            <strong>{row.event.title}</strong>
            {row.event.detail ? <span>{row.event.detail}</span> : null}
          </div>
        </div>
      )))}
    </>
  );
};

function isNeverStartedRun(run: CloudAgentRunSummary): boolean {
  return !run.cloudAgentId && !run.prUrl && !LIVE_RUN_STATUSES.includes(run.status);
}

const CloudRunHistoryRow: React.FC<{
  run: CloudAgentRunSummary;
  isCurrent: boolean;
  continuePending: boolean;
  onContinueRun: (runId: string) => void;
}> = ({ run, isCurrent, continuePending, onContinueRun }) => (
  <div className={styles['run-history-item']} data-status={run.status}>
    <div>
      <strong>
        {cloudRunStatusText(run)}
        {isCurrent ? <span className={styles['run-history-current']}>Current</span> : null}
      </strong>
      <span>
        {run.cloudAgentId ?? 'No cloud agent started'}
        {run.createdAt && run.createdAt !== new Date(0).toISOString()
          ? ` · ${new Date(run.createdAt).toLocaleString()}`
          : ''}
      </span>
    </div>
    {run.prUrl ? (
      <a
        href={run.prUrl}
        target="_blank"
        rel="noreferrer"
        {...{ 'data-testid': `my-work-cloud-run-history-pr-${run.runId}` }}
      >
        {prStatusText(run) ?? 'PR'} ↗
      </a>
    ) : null}
    {!isCurrent && run.cloudAgentId && !LIVE_RUN_STATUSES.includes(run.status) ? (
      <button
        type="button"
        className={styles['run-context-btn']}
        disabled={continuePending}
        title="Send a follow-up to this cloud agent on its branch"
        onClick={() => onContinueRun(run.runId)}
        {...{ 'data-testid': `my-work-continue-cloud-run-${run.runId}` }}
      >
        Continue
      </button>
    ) : null}
  </div>
);

const CloudRunHistory: React.FC<{
  itemId: number;
  currentRun: CloudAgentRunSummary;
  runs: CloudAgentRunSummary[] | undefined;
  isLoading: boolean;
  error: unknown;
  continuePending: boolean;
  onContinueRun: (runId: string) => void;
}> = ({ itemId, currentRun, runs, isLoading, error, continuePending, onContinueRun }) => {
  if (isLoading) return <p className={styles['run-history-message']}>Loading run history…</p>;
  if (error) return <p className={styles['run-history-message']}>Run history is unavailable.</p>;

  const allRuns = runs?.length ? runs : [currentRun];
  const shown = allRuns.filter((run) => run.runId === currentRun.runId || !isNeverStartedRun(run));
  const neverStarted = allRuns.filter((run) => run.runId !== currentRun.runId && isNeverStartedRun(run));

  return (
    <section className={styles['run-history']} aria-labelledby={`cloud-run-history-${itemId}`}>
      <div className={styles['run-history-heading']}>
        <h3 id={`cloud-run-history-${itemId}`}>Run history</h3>
        <p>Every cloud agent run for this work item.</p>
      </div>
      <div className={styles['run-history-list']}>
        {shown.map((run) => (
          <CloudRunHistoryRow
            key={run.runId}
            run={run}
            isCurrent={run.runId === currentRun.runId}
            continuePending={continuePending}
            onContinueRun={onContinueRun}
          />
        ))}
      </div>
      {neverStarted.length > 0 ? (
        <details
          className={styles['run-history-never-started']}
          {...{ 'data-testid': `my-work-cloud-run-history-never-started-${itemId}` }}
        >
          <summary>
            {neverStarted.length === 1
              ? '1 attempt never started a cloud agent'
              : `${neverStarted.length} attempts never started a cloud agent`}
          </summary>
          <div className={styles['run-history-list']}>
            {neverStarted.map((run) => (
              <CloudRunHistoryRow
                key={run.runId}
                run={run}
                isCurrent={false}
                continuePending={continuePending}
                onContinueRun={onContinueRun}
              />
            ))}
          </div>
        </details>
      ) : null}
    </section>
  );
};

function emptyActivityCopy(run: CloudAgentRunSummary): { title: string; detail: string } {
  switch (run.status) {
    case 'queued':
      return {
        title: 'Starting',
        detail: 'Sending this run to Cursor.',
      };
    case 'dispatched':
    case 'running':
      return {
        title: cloudRunStatusText(run),
        detail: 'Updates will appear here when available.',
      };
    case 'completed':
      return {
        title: 'No activity recorded',
        detail: run.finishedWithoutPr ? 'Run finished without a pull request.' : '',
      };
    case 'failed':
      return {
        title: cloudRunStatusText(run),
        detail: run.lastError ?? 'No activity recorded.',
      };
    case 'cancelled':
      return {
        title: 'Run cancelled',
        detail: 'No activity recorded.',
      };
  }
}

const STEER_OUTCOME_NOTICE: Record<CloudAgentSteerOutcome, string> = {
  delivered: 'Delivered to the running agent.',
  queued: 'Cursor queued this as the next step.',
  not_delivered: 'Cursor could not take it during this step. Send it again after the run finishes.',
};

/** Sends a message to a running Cloud Agent run. The activity stream shows the agent's reply. */
const CloudRunSteerComposer: React.FC<{ sessionId: string; itemId: number; canSend: boolean }> = ({
  sessionId,
  itemId,
  canSend,
}) => {
  const steer = useSteerCloudAgentRun();
  const [text, setText] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const trimmed = text.trim();

  const handleSend = async () => {
    if (!canSend || !trimmed) return;
    setError(null);
    setNotice(null);
    try {
      const result = await steer.mutateAsync({ sessionId, prompt: trimmed });
      setText('');
      setNotice(STEER_OUTCOME_NOTICE[result.outcome]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send to the agent.');
    }
  };

  return (
    <div className={styles['run-steer']} {...{ 'data-testid': `my-work-cloud-run-steer-${itemId}` }}>
      <label className={styles['run-steer-label']} htmlFor={`cloud-run-steer-${itemId}`}>
        Update the running agent
      </label>
      <p className={styles['run-steer-hint']}>
        {canSend
          ? 'Sent at the agent’s next step. Its reply appears in Activity.'
          : 'You can send an update once the agent starts running.'}
      </p>
      <div className={styles['run-steer-row']}>
        <textarea
          id={`cloud-run-steer-${itemId}`}
          className={styles['run-steer-input']}
          rows={2}
          maxLength={4000}
          value={text}
          disabled={!canSend || steer.isPending}
          placeholder={canSend ? 'Add a correction or a question for the agent' : 'Waiting for the agent to start'}
          onChange={(event) => setText(event.target.value)}
          {...{ 'data-testid': `my-work-cloud-run-steer-input-${itemId}` }}
        />
        <button
          className={styles['cloud-resume-btn']}
          type="button"
          disabled={!canSend || !trimmed || steer.isPending}
          onClick={() => void handleSend()}
          {...{ 'data-testid': `my-work-cloud-run-steer-send-${itemId}` }}
        >
          {steer.isPending ? 'Sending…' : 'Send update'}
        </button>
      </div>
      {notice ? <p className={styles['run-steer-notice']} role="status">{notice}</p> : null}
      {error ? <p className={styles['run-steer-error']} role="alert">{error}</p> : null}
    </div>
  );
};

const CloudRunDrawer: React.FC<CloudRunDrawerProps> = ({
  item,
  run,
  sessionId,
  isLive,
  onClose,
  onContinueRun,
  continuePending,
  'data-testid': testId,
}) => {
  const [drawerWidth, setDrawerWidth] = useState(readStoredRunDrawerWidth);
  const [isResizing, setIsResizing] = useState(false);
  const [selectedTab, setSelectedTab] = useState('activity' as CloudRunDrawerTab);
  const activityRef = useRef<HTMLDivElement | null>(null);
  const dragStartXRef = useRef(0);
  const dragStartWidthRef = useRef(DEFAULT_RUN_DRAWER_WIDTH);
  const resizeJustEndedRef = useRef(false);

  const activity = useCloudAgentActivityStream(
    sessionId,
    run.runId,
    run.status !== 'queued',
  );
  const emptyActivity = emptyActivityCopy(run);
  const history = useCloudAgentRunHistory(sessionId, true);
  const tabs = CLOUD_RUN_DRAWER_TABS.filter((tab) => tab.id !== 'context' || run.cloudAgentId);
  const activeTab = tabs.some((tab) => tab.id === selectedTab) ? selectedTab : 'activity';
  const prLabel = prStatusText(run);
  const canSteer = isLive && run.status !== 'queued';
  const canContinue = !isLive && !!run.cloudAgentId;

  const handleResizeMouseDown = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    dragStartXRef.current = event.clientX;
    dragStartWidthRef.current = drawerWidth;
    setIsResizing(true);
  };

  const handleBackdropClick = () => {
    // A drag released over the backdrop synthesizes a click here; ignore that one.
    if (resizeJustEndedRef.current) {
      resizeJustEndedRef.current = false;
      return;
    }
    onClose();
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (!isResizing) return;
    const onMouseMove = (event: MouseEvent) => {
      const delta = dragStartXRef.current - event.clientX;
      setDrawerWidth(
        Math.min(
          MAX_RUN_DRAWER_WIDTH,
          Math.max(MIN_RUN_DRAWER_WIDTH, dragStartWidthRef.current + delta),
        ),
      );
    };
    const onMouseUp = () => {
      resizeJustEndedRef.current = true;
      setIsResizing(false);
    };
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    return () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [isResizing]);

  useEffect(() => {
    if (isResizing) return;
    window.localStorage.setItem(RUN_DRAWER_WIDTH_KEY, String(drawerWidth));
  }, [drawerWidth, isResizing]);

  useEffect(() => {
    const element = activityRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [activity.events, activeTab]);

  return (
    <>
      <button
        type="button"
        className={styles['run-drawer-backdrop']}
        aria-label="Close cloud run details"
        onClick={handleBackdropClick}
        {...{ 'data-testid': `my-work-cloud-run-drawer-backdrop-${item.id}` }}
      />
      <aside
        className={`${styles['run-drawer']}${isResizing ? ` ${styles['run-drawer-resizing']}` : ''}`}
        style={{ width: drawerWidth }}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`cloud-run-drawer-title-${item.id}`}
        {...{ 'data-testid': testId ?? `my-work-cloud-run-drawer-${item.id}` }}
      >
        <div
          className={styles['run-drawer-resize-handle']}
          onMouseDown={handleResizeMouseDown}
          onDoubleClick={() => setDrawerWidth(DEFAULT_RUN_DRAWER_WIDTH)}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize cloud run details panel"
          title="Drag to resize · double-click to reset"
          {...{ 'data-testid': `my-work-cloud-run-drawer-resize-${item.id}` }}
        />
        <header className={styles['run-drawer-header']}>
          <div className={styles['run-drawer-heading']}>
            <span className={styles['run-drawer-eyebrow']}>Cloud agent run · #{item.id}</span>
            <h2 id={`cloud-run-drawer-title-${item.id}`}>{item.title}</h2>
            <div className={styles['run-drawer-status-row']}>
              <strong
                className={styles['run-drawer-status']}
                data-status={run.status}
                {...{ 'data-testid': `my-work-cloud-run-drawer-status-${item.id}` }}
              >
                <i aria-hidden="true" />
                {cloudRunStatusText(run)}
              </strong>
              {isLive && activity.isConnected ? (
                <span className={styles['live-indicator']}>Live</span>
              ) : null}
              {run.prUrl ? (
                <a
                  className={styles['run-drawer-pr']}
                  href={run.prUrl}
                  target="_blank"
                  rel="noreferrer"
                  {...{ 'data-testid': `my-work-cloud-run-drawer-pr-${item.id}` }}
                >
                  {prLabel ? `Pull request · ${prLabel}` : 'Open pull request'}
                  <span aria-hidden="true">↗</span>
                </a>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            className={styles['run-drawer-close']}
            aria-label="Close cloud run details"
            onClick={onClose}
            {...{ 'data-testid': `my-work-cloud-run-drawer-close-${item.id}` }}
          >
            ×
          </button>
        </header>

        {run.status === 'failed' && run.lastError ? (
          <p
            className={styles['run-failure-banner']}
            role="alert"
            {...{ 'data-testid': `my-work-cloud-run-drawer-error-${item.id}` }}
          >
            {run.lastError}
          </p>
        ) : null}

        <div className={styles['run-drawer-tabs']} role="tablist" aria-label="Cloud run sections">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`cloud-run-tab-${tab.id}-${item.id}`}
              aria-selected={activeTab === tab.id}
              aria-controls={`cloud-run-panel-${tab.id}-${item.id}`}
              className={styles['run-drawer-tab']}
              onClick={() => setSelectedTab(tab.id)}
              {...{ 'data-testid': `my-work-cloud-run-tab-${tab.id}-${item.id}` }}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {activeTab === 'activity' ? (
          <div
            ref={activityRef}
            id={`cloud-run-panel-activity-${item.id}`}
            role="tabpanel"
            aria-labelledby={`cloud-run-tab-activity-${item.id}`}
            className={`${styles['run-drawer-panel']} ${styles['run-activity-stream']}`}
            aria-live="polite"
            {...{ 'data-testid': `my-work-cloud-run-activity-${item.id}` }}
          >
            <CloudRunActivityFeed events={activity.events} empty={emptyActivity} />
            {activity.error ? (
              <p className={styles['run-activity-error']} role="status">
                {activity.error}
              </p>
            ) : null}
          </div>
        ) : null}

        {activeTab === 'context' && run.cloudAgentId ? (
          <div
            id={`cloud-run-panel-context-${item.id}`}
            role="tabpanel"
            aria-labelledby={`cloud-run-tab-context-${item.id}`}
            className={styles['run-drawer-panel']}
          >
            <CloudAgentContextSection cloudAgentId={run.cloudAgentId} itemId={item.id} defaultOpen />
          </div>
        ) : null}

        {activeTab === 'details' ? (
          <div
            id={`cloud-run-panel-details-${item.id}`}
            role="tabpanel"
            aria-labelledby={`cloud-run-tab-details-${item.id}`}
            className={styles['run-drawer-panel']}
          >
            <div className={styles['run-details-ids']}>
              {run.cloudAgentId ? (
                <CopyableId
                  label="Cursor cloud agent"
                  value={run.cloudAgentId}
                  testId={`my-work-copy-cloud-agent-id-${item.id}`}
                />
              ) : (
                <div className={styles['copyable-cell']}>
                  <span>Cursor cloud agent</span>
                  <code>Not started</code>
                </div>
              )}
              <CopyableId
                label="Apex run ID"
                value={run.runId}
                testId={`my-work-copy-run-id-${item.id}`}
              />
              {sessionId ? (
                <CopyableId
                  label="Apex session ID"
                  value={sessionId}
                  testId={`my-work-copy-session-id-${item.id}`}
                />
              ) : null}
            </div>
            <CloudRunHistory
              itemId={item.id}
              currentRun={run}
              runs={history.data}
              isLoading={history.isLoading}
              error={history.error}
              continuePending={continuePending}
              onContinueRun={onContinueRun}
            />
          </div>
        ) : null}

        {isLive && sessionId ? (
          <footer className={styles['run-drawer-footer']}>
            <CloudRunSteerComposer sessionId={sessionId} itemId={item.id} canSend={canSteer} />
          </footer>
        ) : canContinue ? (
          <footer className={styles['run-drawer-footer']}>
            <div className={styles['run-drawer-continue']}>
              <span>Starts a follow-up run on this agent&rsquo;s branch.</span>
              <button
                type="button"
                className={styles['cloud-resume-btn']}
                disabled={continuePending}
                onClick={() => onContinueRun(run.runId)}
                {...{ 'data-testid': `my-work-continue-cloud-run-${run.runId}` }}
              >
                Continue this agent
              </button>
            </div>
          </footer>
        ) : null}
      </aside>
    </>
  );
};

const CloudAgentEnabledRowAction: React.FC<{
  item: AssignedWorkItem;
  project: string;
  activeSession?: ActiveDevSession;
  /** True until the first active-sessions response arrives. */
  cloudStatusPending: boolean;
  /** True when that response failed and there is no session data to trust. */
  cloudStatusUnavailable: boolean;
  /** Prompt drafted in the work item chat. Pre-fills the start dialog. */
  draftCustomPrompt?: string;
}> = ({ item, project, activeSession, cloudStatusPending, cloudStatusUnavailable, draftCustomPrompt }) => {
  const startCloud = useStartCloudAgentRun();
  const cancelCloud = useCancelCloudAgentRun();
  const { flags } = useFeatureFlags(project);
  const launchChooser = flags[CLOUD_AGENT_GUIDED_LAUNCH_FLAG] === true;
  const [chooserIntent, setChooserIntent] = useState<'start' | 'retry' | null>(null);
  const launchOptions = useCloudAgentLaunchOptions(project, item.id, chooserIntent !== null);
  const [startedSessionId, setStartedSessionId] = useState<string | null>(null);
  const [optimisticRun, setOptimisticRun] = useState<CloudAgentRunSummary | null>(null);
  const [cancelledRunId, setCancelledRunId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [localBranchOpen, setLocalBranchOpen] = useState(false);
  const sessionId = startedSessionId ?? activeSession?.id ?? null;
  const { data: polledRun } = useCloudAgentRun(sessionId);
  const { data: sessionDetail } = useDevSession(sessionId);
  const serverRun = polledRun ?? activeSession?.cloudAgentRun ?? null;
  const leftoverWork = sessionDetail
    ? sessionDetail.leftoverWork
    : sessionId === activeSession?.id
      ? activeSession.leftoverWork
      : null;
  const latestRun =
    optimisticRun && serverRun?.runId !== optimisticRun.runId
      ? optimisticRun
      : serverRun ?? optimisticRun;
  const currentRun =
    latestRun && cancelledRunId === latestRun.runId
      ? { ...latestRun, status: 'cancelled' as const }
      : latestRun;
  const isLive =
    currentRun?.status === 'queued' ||
    currentRun?.status === 'dispatched' ||
    currentRun?.status === 'running';

  // Work items often arrive before sessions. Without this hold the row paints
  // "Start cloud agent" for a run that is already saved.
  if (!sessionId && (cloudStatusPending || cloudStatusUnavailable)) {
    const loading = cloudStatusPending;
    return (
      <div className={styles['cloud-slot']} aria-busy={loading ? 'true' : undefined}>
        <span
          className={styles['cloud-status-pending']}
          role="status"
          {...{ 'data-testid': `my-work-cloud-status-${loading ? 'loading' : 'unavailable'}-${item.id}` }}
        >
          <span className={styles['cloud-status-dot']} aria-hidden="true" />
          {loading ? 'Loading cloud status…' : 'Cloud status unavailable'}
        </span>
      </div>
    );
  }

  const handleStartOrResume = async (choice?: {
    intent: 'start' | 'resume' | 'retry';
    /** Resume only: the earlier run whose cloud agent should continue. */
    sourceRunId?: string;
    skillPath?: string;
    model?: string;
    customPrompt?: string;
  }) => {
    setActionError(null);
    try {
      const result = await startCloud.mutateAsync({
        workItemId: item.id,
        project,
        intent: choice?.intent ?? 'start',
        ...(choice?.sourceRunId ? { sourceRunId: choice.sourceRunId } : {}),
        ...(launchChooser ? {
          skillPath: choice?.skillPath,
          model: choice?.model,
          ...(choice?.customPrompt ? { customPrompt: choice.customPrompt } : {}),
        } : {}),
      });
      setStartedSessionId(result.sessionId);
      setCancelledRunId(null);
      setOptimisticRun({
        runId: result.runId,
        status: 'dispatched',
        cloudAgentId: null,
        branchName: null,
        createdAt: new Date().toISOString(),
        prUrl: null,
        prStatus: 'none',
        finishedWithoutPr: false,
        terminalReason: null,
        checkResults: null,
        failingChecks: [],
        lastError: null,
      });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Unable to start Cloud Development.');
      return false;
    }
    return true;
  };

  const launchDialog = chooserIntent ? (
    <CloudAgentLaunchDialog
      {...{ 'data-testid': 'my-work-cloud-agent-launch-dialog' }}
      title={chooserIntent === 'retry' ? 'Retry cloud agent' : 'Start cloud agent'}
      reason={launchOptions.data?.reason ?? ''}
      skills={launchOptions.data?.skills ?? []}
      models={launchOptions.data?.models ?? []}
      defaultSkillPath={
        chooserIntent === 'retry'
          ? (launchOptions.data?.priorSkillPath ?? launchOptions.data?.recommendedSkillPath ?? '')
          : (launchOptions.data?.recommendedSkillPath ?? '')
      }
      defaultModel={
        chooserIntent === 'retry'
          ? (launchOptions.data?.priorModel ?? launchOptions.data?.recommendedModel ?? '')
          : (launchOptions.data?.recommendedModel ?? '')
      }
      requireTask={false}
      allowCustomPrompt
      defaultCustomPrompt={
        chooserIntent === 'retry'
          ? (launchOptions.data?.priorCustomPrompt ?? '')
          : (draftCustomPrompt ?? '')
      }
      loading={launchOptions.isLoading}
      loadError={launchOptions.error instanceof Error ? launchOptions.error.message : null}
      pending={startCloud.isPending}
      error={actionError}
      onClose={() => setChooserIntent(null)}
      onConfirm={(value) => {
        void handleStartOrResume({
          intent: chooserIntent,
          skillPath: value.skillPath,
          model: value.model,
          customPrompt: value.customPrompt,
        }).then((started) => {
          if (started) setChooserIntent(null);
        });
      }}
    />
  ) : null;

  const handleCancel = async () => {
    if (!sessionId || !currentRun) return;
    setActionError(null);
    try {
      await cancelCloud.mutateAsync(sessionId);
      setCancelledRunId(currentRun.runId);
      setOptimisticRun(null);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Unable to cancel Cloud Development.');
    }
  };

  if (!currentRun) {
    return (
      <div className={styles['cloud-slot']}>
        <button
          className={styles['cloud-dev-btn']}
          type="button"
          disabled={startCloud.isPending}
          title="Start a Cloud Agent on this work item"
          onClick={() => {
            // @feature-flag:cloud-agent-guided-launch start winner=enabled
            if (launchChooser) {
              // @feature-flag:cloud-agent-guided-launch enabled-start
              setChooserIntent('start');
              // @feature-flag:cloud-agent-guided-launch enabled-end
            } else {
              // @feature-flag:cloud-agent-guided-launch disabled-start
              void handleStartOrResume();
              // @feature-flag:cloud-agent-guided-launch disabled-end
            }
            // @feature-flag:cloud-agent-guided-launch end
          }}
          {...{ 'data-testid': 'my-work-start-cloud-dev-btn' }}
        >
          <span className={styles['cloud-button-icon']} aria-hidden="true">✦</span>
          {startCloud.isPending ? 'Starting cloud agent…' : 'Start cloud agent'}
        </button>
        {actionError ? (
          <span className={styles['cloud-run-error']} role="alert">
            {actionError}
          </span>
        ) : null}
        {launchDialog}
      </div>
    );
  }

  const prStatusLabel = prStatusText(currentRun);
  const pullRequestUrl = currentRun.status === 'completed' ? currentRun.prUrl : null;

  return (
    <>
      <div className={styles['cloud-slot']}>
        <div className={styles['cloud-run-control']} data-status={currentRun.status}>
          <button
            type="button"
            className={styles['cloud-run-summary']}
            onClick={() => setDrawerOpen(true)}
            aria-label={`View cloud agent run details: ${cloudRunStatusText(currentRun)}`}
            {...{ 'data-testid': `my-work-cloud-run-summary-${item.id}` }}
          >
            <span className={styles['cloud-status-dot']} aria-hidden="true" />
            <span className={styles['cloud-run-copy']} aria-live="polite">
              <span className={styles['cloud-run-label']}>Cloud agent</span>
              <strong
                className={styles['cloud-run-status']}
                {...{ 'data-testid': `my-work-cloud-run-status-${item.id}` }}
              >
                {cloudRunStatusText(currentRun)}
              </strong>
            </span>
            <span className={styles['cloud-details-chevron']} aria-hidden="true">›</span>
          </button>
          <div className={styles['cloud-run-actions']} aria-live="polite">
            {pullRequestUrl ? (
              <a
                className={styles['cloud-pr-link']}
                href={pullRequestUrl}
                target="_blank"
                rel="noreferrer"
                {...{ 'data-testid': `my-work-cloud-run-pr-${item.id}` }}
              >
                View PR
              </a>
            ) : null}
            {prStatusLabel ? (
              <span className={styles['cloud-pr-status']} {...{ 'data-testid': 'my-work-row-pr-status' }}>
                {prStatusLabel}
              </span>
            ) : null}
            <CurrentRunChecksSummary
              prUrl={currentRun.prUrl}
              finishedWithoutPr={currentRun.finishedWithoutPr}
              failingChecks={currentRun.failingChecks}
            />
            {sessionId ? <LeftoverWorkList sessionId={sessionId} summary={leftoverWork} /> : null}
            {currentRun.status === 'failed' && currentRun.lastError ? (
              <span
                className={styles['cloud-run-failure-detail']}
                role="alert"
                title={currentRun.lastError}
                {...{ 'data-testid': `my-work-cloud-run-error-${item.id}` }}
              >
                {currentRun.lastError}
              </span>
            ) : null}
            {isSafeBranchName(currentRun.branchName) ? (
              <button
                className={styles['cloud-resume-btn']}
                type="button"
                title="Check out the branch the cloud agent created and continue in Cursor"
                onClick={() => setLocalBranchOpen(true)}
                {...{ 'data-testid': `my-work-open-branch-locally-${item.id}` }}
              >
                <span aria-hidden="true">⎇</span>
                {currentRun.status === 'completed' ? 'Open in Cursor' : 'Open branch locally'}
              </button>
            ) : null}
            {isLive ? (
              <button
                className={styles['cloud-cancel-btn']}
                type="button"
                disabled={cancelCloud.isPending}
                onClick={() => void handleCancel()}
                {...{ 'data-testid': `my-work-cancel-cloud-run-${item.id}` }}
              >
                {cancelCloud.isPending ? 'Cancelling…' : 'Cancel'}
              </button>
            ) : pullRequestUrl ? null : (
              <button
                className={styles['cloud-resume-btn']}
                type="button"
                disabled={startCloud.isPending}
                onClick={() => void handleStartOrResume({ intent: 'resume' })}
                {...{ 'data-testid': `my-work-resume-cloud-run-${item.id}` }}
              >
                <span aria-hidden="true">↻</span>
                {startCloud.isPending ? 'Resuming…' : 'Resume run'}
              </button>
            )}
            {!isLive && !pullRequestUrl && launchChooser ? (
              <button
                className={styles['cloud-resume-btn']}
                type="button"
                disabled={startCloud.isPending}
                onClick={() => setChooserIntent('retry')}
                {...{ 'data-testid': `my-work-retry-cloud-run-${item.id}` }}
              >
                Retry
              </button>
            ) : null}
          </div>
        </div>
        {actionError ? (
          <span className={styles['cloud-run-error']} role="alert">
            {actionError}
          </span>
        ) : null}
      </div>
      {drawerOpen ? (
        <CloudRunDrawer
          item={item}
          run={currentRun}
          sessionId={sessionId}
          isLive={isLive}
          onClose={() => setDrawerOpen(false)}
          continuePending={startCloud.isPending}
          onContinueRun={(runId) => {
            setDrawerOpen(false);
            void handleStartOrResume({ intent: 'resume', sourceRunId: runId });
          }}
          {...{ 'data-testid': `my-work-cloud-run-drawer-${item.id}` }}
        />
      ) : null}
      {localBranchOpen && isSafeBranchName(currentRun.branchName) ? (
        <OpenBranchLocallyModal
          branchName={currentRun.branchName}
          title={item.title}
          workItemId={item.id}
          cloudAgentId={currentRun.cloudAgentId}
          prUrl={currentRun.prUrl}
          onClose={() => setLocalBranchOpen(false)}
          data-testid={`my-work-open-branch-locally-modal-${item.id}`}
        />
      ) : null}
      {launchDialog}
    </>
  );
};

const CloudAgentRowAction: React.FC<{
  item: AssignedWorkItem;
  project: string;
  activeSession?: ActiveDevSession;
  cloudStatusPending: boolean;
  cloudStatusUnavailable: boolean;
  draftCustomPrompt?: string;
}> = ({ item, project, activeSession, cloudStatusPending, cloudStatusUnavailable, draftCustomPrompt }) => {
  const flagOn = useFeatureFlag(MY_WORK_CLOUD_AGENT_FLAG, project);

  // @feature-flag:my-work-cloud-agent start winner=enabled
  return flagOn ? (
    // @feature-flag:my-work-cloud-agent enabled-start
    <>
      <CloudAgentEnabledRowAction
        item={item}
        project={project}
        activeSession={activeSession}
        cloudStatusPending={cloudStatusPending}
        cloudStatusUnavailable={cloudStatusUnavailable}
        draftCustomPrompt={draftCustomPrompt}
      />
    </>
    // @feature-flag:my-work-cloud-agent enabled-end
  ) : (
    // @feature-flag:my-work-cloud-agent disabled-start
    null
    // @feature-flag:my-work-cloud-agent disabled-end
  );
  // @feature-flag:my-work-cloud-agent end
};

export type ApexStatusFilter = 'all' | MyWorkStatus;

export const APEX_STATUS_FILTERS: { id: ApexStatusFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'ready', label: 'Ready' },
  { id: 'in_progress', label: 'In Progress' },
  { id: 'complete', label: 'Complete' },
];

/** Keep a PRD/Epic group when filtering by feature status. */
export function filterApexBacklogByStatus(
  groups: ApexBacklogGroup[],
  sessions: ActiveDevSession[],
  filter: ApexStatusFilter,
  /** Feature keys (`prdId:featureId`) treated as Complete before sessions refetch. */
  locallyCompleted: ReadonlySet<string> = new Set(),
): ApexBacklogGroup[] {
  if (filter === 'all' && locallyCompleted.size === 0) return groups;

  return groups
    .map((group) => {
      const epics = group.epics
        .map((epic) => {
          const features = epic.features.filter((feature) => {
            const key = `${feature.prdId}:${feature.featureId}`;
            const readiness = computeFeatureWorkStatus(feature, sessions, sessions);
            const state: MyWorkStatus =
              readiness.state === 'complete' || locallyCompleted.has(key)
                ? 'complete'
                : readiness.state;
            return filter === 'all' || state === filter;
          });
          return { ...epic, features };
        })
        .filter((epic) => epic.features.length > 0);
      return { ...group, epics };
    })
    .filter((group) => group.epics.length > 0);
}

/**
 * Filter Apex backlog by a case-insensitive title query against PRD, Epic,
 * and Feature titles (also matches feature ids like FEAT-001).
 *
 * - PRD title match → keep all epics/features under that PRD
 * - Epic title match → keep all features under that epic
 * - Otherwise → keep only features whose title or id matches
 */
export function filterApexBacklogBySearch(
  groups: ApexBacklogGroup[],
  searchQuery: string,
): ApexBacklogGroup[] {
  const q = searchQuery.trim().toLowerCase();
  if (!q) return groups;

  return groups
    .map((group) => {
      const prdMatches = group.prdTitle.toLowerCase().includes(q);
      const epics = group.epics
        .map((epic) => {
          const epicMatches = epic.epicTitle.toLowerCase().includes(q);
          const features =
            prdMatches || epicMatches
              ? epic.features
              : epic.features.filter(
                  (feature) =>
                    feature.featureTitle.toLowerCase().includes(q) ||
                    feature.featureId.toLowerCase().includes(q),
                );
          return { ...epic, features };
        })
        .filter((epic) => epic.features.length > 0);
      return { ...group, epics };
    })
    .filter((group) => group.epics.length > 0);
}

export type AdoStatusFilter = 'all' | 'new' | 'in_progress' | 'in_pr';
export type AdoTypeFilter = 'all' | 'bug' | 'production_issue' | 'tbi' | 'pbi' | 'feature';
export type AdoCloudFilter = 'all' | 'running' | 'completed' | 'failed';

export const ADO_STATUS_FILTERS: { id: AdoStatusFilter; label: string; title: string }[] = [
  { id: 'all', label: 'All', title: 'Show every assigned work item' },
  { id: 'new', label: 'New', title: 'State is New' },
  { id: 'in_progress', label: 'In Progress', title: 'State is In Progress or Active' },
  { id: 'in_pr', label: 'In PR', title: 'State is In Pull Request' },
];

export const ADO_TYPE_FILTERS: { id: AdoTypeFilter; label: string; title: string }[] = [
  { id: 'all', label: 'Any', title: 'Every work item type' },
  { id: 'bug', label: 'Bug', title: 'Bugs' },
  { id: 'production_issue', label: 'Prod Issue', title: 'Production Issues' },
  { id: 'tbi', label: 'TBI', title: 'Technical Backlog Items' },
  { id: 'pbi', label: 'PBI', title: 'Product Backlog Items' },
  { id: 'feature', label: 'Feature', title: 'Features' },
];

const WORK_ITEM_TYPE_NAMES: Record<Exclude<AdoTypeFilter, 'all'>, readonly string[]> = {
  bug: ['bug'],
  production_issue: ['production issue'],
  tbi: ['technical backlog item', 'tbi'],
  pbi: ['product backlog item', 'pbi'],
  feature: ['feature'],
};

export const ADO_CLOUD_FILTERS: { id: AdoCloudFilter; label: string; title: string }[] = [
  { id: 'all', label: 'Any', title: 'Any cloud agent run, including items with no run' },
  { id: 'running', label: 'Running', title: 'Queued, starting, or running' },
  { id: 'completed', label: 'Completed', title: 'Cloud agent run finished' },
  { id: 'failed', label: 'Failed', title: 'Cloud agent run failed or timed out' },
];

const LIVE_CLOUD_STATUSES = new Set<CloudAgentRunSummary['status']>([
  'queued',
  'dispatched',
  'running',
]);

function matchesAdoStatus(
  item: AssignedWorkItem,
  run: CloudAgentRunSummary | null | undefined,
  status: AdoStatusFilter,
): boolean {
  if (status === 'all') return true;
  const state = item.state.trim().toLowerCase();
  if (status === 'new') return state === 'new';
  if (status === 'in_progress') return state === 'in progress' || state === 'active';
  return state === 'in pull request' || run?.prStatus === 'open';
}

function matchesCloudRun(
  run: CloudAgentRunSummary | null | undefined,
  cloud: AdoCloudFilter,
): boolean {
  if (cloud === 'all') return true;
  if (!run) return false;
  if (cloud === 'running') return LIVE_CLOUD_STATUSES.has(run.status);
  if (cloud === 'completed') return run.status === 'completed';
  return run.status === 'failed';
}

function matchesWorkItemType(item: AssignedWorkItem, type: AdoTypeFilter): boolean {
  if (type === 'all') return true;
  const normalized = item.workItemType.trim().toLowerCase();
  return WORK_ITEM_TYPE_NAMES[type].includes(normalized);
}

/** Short label so a type pill reads at a glance instead of wrapping onto two lines. */
function workItemTypeAbbrev(workItemType: string): string {
  switch (workItemType.trim().toLowerCase()) {
    case 'product backlog item':
      return 'PBI';
    case 'technical backlog item':
      return 'TBI';
    case 'production issue':
      return 'Prod Issue';
    default:
      return workItemType;
  }
}

function workItemTypeBadgeClass(workItemType: string): string {
  switch (workItemType.trim().toLowerCase()) {
    case 'feature':
      return styles['type-feature'];
    case 'bug':
      return styles['type-bug'];
    case 'production issue':
      return styles['type-production-issue'];
    case 'product backlog item':
      return styles['type-pbi'];
    case 'technical backlog item':
      return styles['type-tbi'];
    default:
      return styles['type-default'];
  }
}

type WorkItemStateBucket = 'new' | 'active' | 'review' | 'done' | 'other';

const WORK_ITEM_STATE_BUCKETS: Record<Exclude<WorkItemStateBucket, 'other'>, readonly string[]> = {
  new: ['new', 'to do', 'proposed'],
  active: ['active', 'in progress', 'committed', 'approved', 'doing'],
  review: ['in pull request', 'in review', 'resolved', 'testing', 'ready for test'],
  done: ['done', 'closed', 'completed'],
};

const WORK_ITEM_STATE_BUCKET_ORDER: WorkItemStateBucket[] = ['new', 'active', 'review', 'done', 'other'];

const WORK_ITEM_STATE_BUCKET_LABELS: Record<WorkItemStateBucket, string> = {
  new: 'New',
  active: 'In progress',
  review: 'In review',
  done: 'Done',
  other: 'Other',
};

function workItemStateBucket(state: string): WorkItemStateBucket {
  const normalized = state.trim().toLowerCase();
  for (const bucket of ['new', 'active', 'review', 'done'] as const) {
    if (WORK_ITEM_STATE_BUCKETS[bucket].includes(normalized)) return bucket;
  }
  return 'other';
}

function workItemStateClass(state: string): string {
  return styles[`state-${workItemStateBucket(state)}`];
}

const StackChildSummary: React.FC<{ items: AssignedWorkItem[] }> = ({ items }) => {
  const counts = new Map<WorkItemStateBucket, number>();
  for (const item of items) {
    const bucket = workItemStateBucket(item.state);
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }
  return (
    <span className={styles['stack-summary']}>
      <span className={styles['stack-count']}>
        {items.length} item{items.length === 1 ? '' : 's'}
      </span>
      {WORK_ITEM_STATE_BUCKET_ORDER.filter((bucket) => counts.has(bucket)).map((bucket) => (
        <span key={bucket} className={styles['stack-bucket']}>
          <span className={`${styles['stack-dot']} ${styles[`dot-${bucket}`]}`} aria-hidden="true" />
          {counts.get(bucket)} {WORK_ITEM_STATE_BUCKET_LABELS[bucket]}
        </span>
      ))}
    </span>
  );
};

/**
 * Client-side filter for ADO assigned work items. Search matches the title
 * or the work item id (`55031` and `#55031`). Status, type, and cloud filters combine.
 */
export function filterAssignedWorkItems(
  items: AssignedWorkItem[],
  options: {
    status: AdoStatusFilter;
    type?: AdoTypeFilter;
    cloud: AdoCloudFilter;
    search: string;
    cloudRunByWorkItemId?: ReadonlyMap<number, CloudAgentRunSummary | null | undefined>;
  },
): AssignedWorkItem[] {
  const query = options.search.trim().toLowerCase();
  const idQuery = query.startsWith('#') ? query.slice(1) : query;
  const type = options.type ?? 'all';

  return items.filter((item) => {
    if (item.groupingOnly) return false;
    if (query) {
      const idText = String(item.id);
      const searchHit = item.title.toLowerCase().includes(query) || idText.includes(idQuery);
      if (!searchHit) return false;
    }
    const run = options.cloudRunByWorkItemId?.get(item.id);
    return matchesAdoStatus(item, run, options.status)
      && matchesWorkItemType(item, type)
      && matchesCloudRun(run, options.cloud);
  });
}

export interface AssignedWorkStack {
  feature: AssignedWorkItem | null;
  children: AssignedWorkItem[];
}

/**
 * Feature on top, then the PBIs, TBIs, and bugs that belong to it.
 * A parent pulled in only for the stack stays even when it is not assigned.
 */
export function stackAssignedWorkItems(items: AssignedWorkItem[]): AssignedWorkStack[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const featureIdFor = (item: AssignedWorkItem): number | null => {
    if (item.workItemType === 'Feature') return item.id;
    const seen = new Set<number>();
    let parentId = item.parentId ?? null;
    while (parentId != null && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = byId.get(parentId);
      if (!parent) return null;
      if (parent.workItemType === 'Feature') return parent.id;
      parentId = parent.parentId ?? null;
    }
    return null;
  };

  const childrenByFeature = new Map<number, AssignedWorkItem[]>();
  for (const item of items) {
    if (item.groupingOnly || item.workItemType === 'Feature') continue;
    const featureId = featureIdFor(item);
    if (featureId == null) continue;
    const children = childrenByFeature.get(featureId) ?? [];
    children.push(item);
    childrenByFeature.set(featureId, children);
  }

  const childIds = new Set<number>(
    [...childrenByFeature.values()].flatMap((children) => children.map((child) => child.id)),
  );
  const emitted = new Set<number>();
  const stacks: AssignedWorkStack[] = [];

  for (const item of items) {
    const featureId = item.workItemType === 'Feature' ? item.id : featureIdFor(item);
    const feature = featureId == null ? null : byId.get(featureId);
    if (feature?.workItemType === 'Feature') {
      if (emitted.has(feature.id)) continue;
      const children = childrenByFeature.get(feature.id) ?? [];
      if (feature.groupingOnly && children.length === 0) continue;
      emitted.add(feature.id);
      stacks.push({ feature, children });
      continue;
    }
    if (childIds.has(item.id) || emitted.has(item.id)) continue;
    emitted.add(item.id);
    stacks.push({ feature: null, children: [item] });
  }

  return stacks;
}

function featureCompleteKey(prdId: string, featureId: string): string {
  return `${prdId}:${featureId}`;
}

function formatStatusAt(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function statusBadgeClass(state: MyWorkStatus): string {
  switch (state) {
    case 'ready':
      return styles['ready-badge'];
    case 'in_progress':
      return styles['active-badge'];
    case 'complete':
      return styles['completed-badge'];
  }
}

const WorkStatusBadge: React.FC<{
  state: MyWorkStatus;
  statusAt: string | null;
  'data-testid'?: string;
}> = ({ state, statusAt, 'data-testid': testId }) => {
  const formatted = formatStatusAt(statusAt);
  return (
    <span
      className={styles['status-with-time']}
      {...(testId ? { 'data-testid': testId } : {})}
    >
      <span className={statusBadgeClass(state)}>{formatMyWorkStatusLabel(state)}</span>
      {formatted && <span className={styles['status-timestamp']}>{formatted}</span>}
    </span>
  );
};

const ApexBacklogView: React.FC<{
  project: string;
  activeSessions: ActiveDevSession[];
}> = ({ project, activeSessions }) => {
  const { data: backlogGroups, isLoading, error } = useApexBacklogFeatures(project);
  const closeSession = useCloseDevSession();
  const completeFeature = useCompleteFeature();
  const startLocalFeature = useStartLocalFeature();
  const [closingId, setClosingId] = useState<string | null>(null);
  const [completingFeature, setCompletingFeature] = useState<string | null>(null);
  const [openPrds, setOpenPrds] = useState<Set<string>>(() => new Set());
  const [openEpics, setOpenEpics] = useState<Set<string>>(() => new Set());
  const [localDevTarget, setLocalDevTarget] = useState<StartLocalDevTarget | null>(null);
  const [selectedContextFeature, setSelectedContextFeature] = useState<BacklogFeatureItem | null>(null);
  const [chatFeature, setChatFeature] = useState<BacklogFeatureItem | null>(null);
  const [statusFilter, setStatusFilter] = useState<ApexStatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [locallyCompleted, setLocallyCompleted] = useState<Set<string>>(() => new Set());

  const allSessions = useMemo(() => activeSessions ?? [], [activeSessions]);

  const filteredGroups = useMemo(() => {
    const byStatus = filterApexBacklogByStatus(
      backlogGroups ?? [],
      allSessions,
      statusFilter,
      locallyCompleted,
    );
    return filterApexBacklogBySearch(byStatus, searchQuery);
  }, [backlogGroups, allSessions, statusFilter, locallyCompleted, searchQuery]);

  // Expand matching PRDs/Epics while searching so hits are visible.
  useEffect(() => {
    if (!searchQuery.trim()) return;
    const prdKeys = new Set(filteredGroups.map((g) => g.prdId));
    const epicKeys = new Set<string>();
    filteredGroups.forEach((g) => g.epics.forEach((_e, i) => epicKeys.add(`${g.prdId}-${i}`)));
    setOpenPrds(prdKeys);
    setOpenEpics(epicKeys);
  }, [searchQuery, filteredGroups]);

  const togglePrd = (prdId: string) => {
    setOpenPrds(prev => {
      const next = new Set(prev);
      if (next.has(prdId)) next.delete(prdId); else next.add(prdId);
      return next;
    });
  };

  const toggleEpic = (key: string) => {
    setOpenEpics(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  const handleClearProgress = async (sessionId: string) => {
    setClosingId(sessionId);
    try {
      await closeSession.mutateAsync(sessionId);
    } finally {
      setClosingId(null);
    }
  };

  const handleComplete = async (feature: BacklogFeatureItem) => {
    setCompletingFeature(feature.featureId);
    try {
      await completeFeature.mutateAsync({ prdId: feature.prdId, featureId: feature.featureId, project });
      setLocallyCompleted(prev => {
        const next = new Set(prev);
        next.add(featureCompleteKey(feature.prdId, feature.featureId));
        return next;
      });
    } finally {
      setCompletingFeature(null);
    }
  };

  const handleStartLocal = async (feature: BacklogFeatureItem) => {
    try {
      await startLocalFeature.mutateAsync({
        prdId: feature.prdId,
        featureId: feature.featureId,
        project,
      });
    } catch {
      // Still open the modal so the user can download the pack even if status
      // persistence fails; the badge will refresh on the next sessions poll.
    }
    setLocalDevTarget({
      kind: 'apex',
      project,
      prdId: feature.prdId,
      featureId: feature.featureId,
      title: feature.featureTitle,
    });
  };

  if (isLoading) {
    return <div className={styles.loading}>Loading Apex backlog features...</div>;
  }

  if (error) {
    return <div className={styles.error}>Failed to load backlog: {error.message}</div>;
  }

  if (!backlogGroups || backlogGroups.length === 0) {
    return (
      <div className={styles.empty} {...{ 'data-testid': 'my-work-empty' }}>
        No approved PRDs with backlog features found for Apex.
      </div>
    );
  }

  return (
    <div className={styles['apex-backlog']} {...{ 'data-testid': 'my-work-apex-backlog' }}>
      {startLocalFeature.error && (
        <div className={styles.error}>{startLocalFeature.error.message}</div>
      )}

      <div className={styles['filters-row']}>
        <div
          className={styles.filters}
          role="toolbar"
          aria-label="Filter features by status"
          {...{ 'data-testid': 'my-work-status-filters' }}
        >
          {APEX_STATUS_FILTERS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className={`${styles['filter-pill']}${statusFilter === id ? ` ${styles['filter-pill-active']}` : ''}`}
              aria-pressed={statusFilter === id}
              onClick={() => setStatusFilter(id)}
              {...{ 'data-testid': `my-work-status-filter-${id}` }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className={styles['search-wrap']}>
          <svg
            className={styles['search-icon']}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="6.5" cy="6.5" r="4.5" />
            <line x1="10" y1="10" x2="14" y2="14" />
          </svg>
          <input
            className={styles['search-input']}
            type="search"
            placeholder="Search PRDs, epics, features…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="Search PRDs, epics, and features"
            {...{ 'data-testid': 'my-work-search-input' }}
          />
        </div>
      </div>

      {filteredGroups.length === 0 ? (
        <div className={styles.empty} {...{ 'data-testid': 'my-work-empty' }}>
          {searchQuery.trim()
            ? 'No PRDs, epics, or features match this search.'
            : 'No features match this filter.'}
        </div>
      ) : (
        filteredGroups.map(group => {
          const featureStatuses = group.epics.flatMap(epic =>
            epic.features.map(feature => {
              const key = featureCompleteKey(feature.prdId, feature.featureId);
              const readiness = computeFeatureWorkStatus(feature, allSessions, allSessions);
              if (readiness.state === 'complete' || locallyCompleted.has(key)) {
                return {
                  ...readiness,
                  state: 'complete' as const,
                  statusAt: readiness.statusAt ?? new Date().toISOString(),
                };
              }
              return readiness;
            }),
          );
          const prdStatus = rollupWorkStatus(featureStatuses);

          return (
            <div key={group.prdId} className={styles['prd-group']}>
              <button
                className={styles['prd-header']}
                onClick={() => togglePrd(group.prdId)}
                type="button"
                aria-expanded={openPrds.has(group.prdId)}
                {...{ 'data-testid': `my-work-prd-toggle-${group.prdId}` }}
              >
                <span className={styles['toggle-icon']}>{openPrds.has(group.prdId) ? '▼' : '▶'}</span>
                <span className={styles['prd-label']}>PRD:</span>
                <span className={styles['prd-title']}>{group.prdTitle}</span>
                <WorkStatusBadge
                  state={prdStatus.state}
                  statusAt={prdStatus.statusAt}
                  {...{ 'data-testid': `my-work-prd-status-${group.prdId}` }}
                />
              </button>

              {openPrds.has(group.prdId) && group.epics.map((epic, epicIdx) => {
                const epicKey = `${group.prdId}-${epicIdx}`;
                const epicFeatureStatuses = epic.features.map(feature => {
                  const key = featureCompleteKey(feature.prdId, feature.featureId);
                  const readiness = computeFeatureWorkStatus(feature, allSessions, allSessions);
                  if (readiness.state === 'complete' || locallyCompleted.has(key)) {
                    return {
                      ...readiness,
                      state: 'complete' as const,
                      statusAt: readiness.statusAt ?? new Date().toISOString(),
                    };
                  }
                  return readiness;
                });
                const epicStatus = rollupWorkStatus(epicFeatureStatuses);

                return (
                  <div key={epicKey} className={styles['epic-group']}>
                    <button
                      className={styles['epic-header']}
                      onClick={() => toggleEpic(epicKey)}
                      type="button"
                      aria-expanded={openEpics.has(epicKey)}
                      {...{ 'data-testid': `my-work-epic-toggle-${epicKey}` }}
                    >
                      <span className={styles['toggle-icon']}>{openEpics.has(epicKey) ? '▼' : '▶'}</span>
                      <span className={styles['epic-label']}>Epic:</span>
                      <span className={styles['epic-title']}>{epic.epicTitle}</span>
                      <WorkStatusBadge
                        state={epicStatus.state}
                        statusAt={epicStatus.statusAt}
                        {...{ 'data-testid': `my-work-epic-status-${epicKey}` }}
                      />
                    </button>

                    {openEpics.has(epicKey) && (
                      <div className={styles['feature-list']} {...{ 'data-testid': 'my-work-feature-list' }}>
                        {epic.features.map(feature => {
                          const key = featureCompleteKey(feature.prdId, feature.featureId);
                          const readiness = computeFeatureWorkStatus(feature, allSessions, allSessions);
                          const isComplete =
                            readiness.state === 'complete' || locallyCompleted.has(key);
                          const isInProgress = !isComplete && readiness.state === 'in_progress';
                          const isBlocked = !!readiness.blockedBy;

                          return (
                            <div key={feature.featureId} className={styles['feature-item']}>
                              <div className={styles['feature-info']}>
                                <div className={styles['feature-title-row']}>
                                  <span className={styles['feature-id']}>{feature.featureId}</span>
                                  <span className={styles['feature-title']}>{feature.featureTitle}</span>
                                </div>
                                <div className={styles['feature-meta']}>
                                  <span className={styles.badge}>{feature.featurePriority}</span>
                                  <span className={styles['item-count']}>{feature.pbiCount} PBIs, {feature.tbiCount} TBIs</span>
                                  {feature.designDocStatus && (
                                    <span className={styles.badge}>Design: {feature.designDocStatus}</span>
                                  )}
                                  <WorkStatusBadge
                                    state={isComplete ? 'complete' : readiness.state}
                                    statusAt={
                                      isComplete
                                        ? (readiness.statusAt ?? new Date().toISOString())
                                        : readiness.statusAt
                                    }
                                    {...{ 'data-testid': `my-work-feature-status-${feature.featureId}` }}
                                  />
                                  {isBlocked && !isComplete && (
                                    <span className={styles['blocked-badge']}>Blocked by {readiness.blockedBy}</span>
                                  )}
                                  {readiness.hasPr && !isComplete && (
                                    <span className={styles['active-badge']}>In PR</span>
                                  )}
                                </div>
                              </div>
                              <div className={styles['item-actions']}>
                                <button
                                  className={styles['view-context-btn']}
                                  onClick={() => setSelectedContextFeature(feature)}
                                  type="button"
                                  title="Inspect PRD, backlog, design artifacts, and prototype"
                                  {...{ 'data-testid': 'my-work-view-context-btn' }}
                                >
                                  View Context
                                </button>
                                <button
                                  className={styles['view-context-btn']}
                                  onClick={() => setChatFeature(feature)}
                                  type="button"
                                  title="Ask questions, estimate effort, or draft a prompt for this feature"
                                  {...{ 'data-testid': `my-work-ask-feature-${feature.featureId}` }}
                                >
                                  Ask
                                </button>
                                {isComplete ? (
                                  <span className={styles['completed-label']}>Done</span>
                                ) : (
                                  <>
                                    {isInProgress && readiness.sessionId && (
                                      <button
                                        className={styles['close-btn']}
                                        onClick={() => handleClearProgress(readiness.sessionId!)}
                                        disabled={closingId === readiness.sessionId}
                                        type="button"
                                        title="Clear in-progress status for this feature"
                                        {...{ 'data-testid': `my-work-clear-progress-${feature.featureId}` }}
                                      >
                                        {closingId === readiness.sessionId ? 'Closing...' : 'Clear Progress'}
                                      </button>
                                    )}
                                    <button
                                      className={styles['complete-btn']}
                                      onClick={() => handleComplete(feature)}
                                      disabled={completingFeature !== null}
                                      type="button"
                                      title="Mark this feature as complete to unblock dependent features"
                                      {...{ 'data-testid': 'my-work-mark-complete-btn' }}
                                    >
                                      {completingFeature === feature.featureId ? 'Completing...' : 'Mark Complete'}
                                    </button>
                                    <button
                                      className={styles['local-dev-btn']}
                                      onClick={() => handleStartLocal(feature)}
                                      disabled={startLocalFeature.isPending}
                                      type="button"
                                      title="Mark In Progress, download a context pack, and open Cursor or VS Code locally"
                                      {...{ 'data-testid': 'my-work-start-local-dev-btn' }}
                                    >
                                      <span className={styles['cloud-button-icon']} aria-hidden="true">
                                        <svg width="13" height="13" viewBox="0 0 24 24">
                                          <rect x="3" y="4" width="18" height="13" rx="2" fill="none" stroke="currentColor" strokeWidth="2" />
                                          <path d="M8 21h8M12 17v4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                                        </svg>
                                      </span>
                                      Start Local Development
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })
      )}

      {localDevTarget && (
        // data-testid-exempt — StartLocalDevModal root already sets data-testid
        <StartLocalDevModal
          target={localDevTarget}
          onClose={() => setLocalDevTarget(null)}
        />
      )}

      {selectedContextFeature && (
        // data-testid-exempt — FeatureContextModal root already sets data-testid
        <FeatureContextModal
          project={project}
          feature={selectedContextFeature}
          onClose={() => setSelectedContextFeature(null)}
        />
      )}

      {chatFeature && (
        // data-testid-exempt — MyWorkItemChatPanel root already sets data-testid
        <MyWorkItemChatPanel
          key={`${chatFeature.prdId}:${chatFeature.featureId}`}
          project={project}
          target={{ kind: 'apex-feature', prdId: chatFeature.prdId, featureId: chatFeature.featureId }}
          title={`${chatFeature.featureId} ${chatFeature.featureTitle}`}
          promptAction={{
            label: 'Copy prompt',
            doneMessage: 'Prompt copied. Paste it into your Cursor chat.',
            onUse: (prompt) => copyToClipboard(prompt),
          }}
          onClose={() => setChatFeature(null)}
        />
      )}
    </div>
  );
};

export const DevWorkbenchView: React.FC = () => {
  const { selectedProject, usesBoardWorkItems } = useAppShell();
  const cloudAgentEnabled = useFeatureFlag(MY_WORK_CLOUD_AGENT_FLAG, selectedProject);
  const usesAppNativeRequirements = isAppNativeRequirementsProject(selectedProject);
  const showBoardAssigned = usesBoardWorkItems;

  const { data: workItems, isLoading, error } = useAssignedWorkItems(
    usesAppNativeRequirements || showBoardAssigned ? null : (selectedProject || null),
  );
  const {
    data: activeSessions,
    isLoading: sessionsLoading,
    isError: sessionsError,
  } = useActiveSessions(selectedProject || null);
  const cloudStatusPending = sessionsLoading && !activeSessions;
  const cloudStatusUnavailable = sessionsError && !activeSessions;
  const [contextWorkItem, setContextWorkItem] = useState<AssignedWorkItem | null>(null);
  const [chatWorkItem, setChatWorkItem] = useState<AssignedWorkItem | null>(null);
  /** Prompts drafted in the work item chat, keyed by work item id. Pre-fill Start cloud agent. */
  const [launchPromptDrafts, setLaunchPromptDrafts] = useState<Record<number, string>>({});
  const [collapsedStacks, setCollapsedStacks] = useState<Set<number>>(() => new Set());
  const [adoStatusFilter, setAdoStatusFilter] = useState<AdoStatusFilter>('all');
  const [adoTypeFilter, setAdoTypeFilter] = useState<AdoTypeFilter>('all');
  const [adoCloudFilter, setAdoCloudFilter] = useState<AdoCloudFilter>('all');
  const [adoSearch, setAdoSearch] = useState('');

  const cloudSessionByWorkItem = useMemo(() => {
    const cloud = new Map<number, ActiveDevSession>();
    if (activeSessions) {
      for (const s of activeSessions) {
        if (s.status !== 'closed' && s.workItemId) {
          if (s.cloudAgentRun && !cloud.has(s.workItemId)) cloud.set(s.workItemId, s);
        }
      }
    }
    return cloud;
  }, [activeSessions]);

  // Keep the API order stable. Starting a run must not move the row away from
  // the pointer; users can separate run states with the Cloud agent filter.
  const stableWorkItems = workItems ?? [];

  const visibleWorkItems = useMemo(() => {
    const cloudRunByWorkItemId = new Map<number, CloudAgentRunSummary | null | undefined>();
    cloudSessionByWorkItem.forEach((session, id) => {
      cloudRunByWorkItemId.set(id, session.cloudAgentRun);
    });
    return filterAssignedWorkItems(stableWorkItems, {
      status: adoStatusFilter,
      type: adoTypeFilter,
      cloud: cloudAgentEnabled ? adoCloudFilter : 'all',
      search: adoSearch,
      cloudRunByWorkItemId: cloudAgentEnabled ? cloudRunByWorkItemId : undefined,
    });
  }, [
    stableWorkItems,
    adoStatusFilter,
    adoTypeFilter,
    adoCloudFilter,
    adoSearch,
    cloudSessionByWorkItem,
    cloudAgentEnabled,
  ]);

  const workItemStacks = useMemo(() => {
    const visibleIds = new Set(visibleWorkItems.map((item) => item.id));
    const byId = new Map(stableWorkItems.map((item) => [item.id, item]));
    const keep = new Set<number>(visibleIds);
    for (const id of visibleIds) {
      const seen = new Set<number>();
      let parentId = byId.get(id)?.parentId ?? null;
      while (parentId != null && !seen.has(parentId)) {
        seen.add(parentId);
        keep.add(parentId);
        parentId = byId.get(parentId)?.parentId ?? null;
      }
    }
    return stackAssignedWorkItems(stableWorkItems.filter((item) => keep.has(item.id)));
  }, [stableWorkItems, visibleWorkItems]);

  const toggleStack = (stackKey: number) => {
    setCollapsedStacks((prev) => {
      const next = new Set(prev);
      if (next.has(stackKey)) next.delete(stackKey); else next.add(stackKey);
      return next;
    });
  };

  useEffect(() => {
    setAdoStatusFilter('all');
    setAdoTypeFilter('all');
    setAdoCloudFilter('all');
    setAdoSearch('');
    setCollapsedStacks(new Set());
  }, [selectedProject]);

  // PBIs, TBIs, and bugs render under their feature. Selecting one of those
  // types opens the group so the matching rows are visible without another click.
  useEffect(() => {
    if (adoTypeFilter === 'bug' || adoTypeFilter === 'tbi' || adoTypeFilter === 'pbi') {
      setCollapsedStacks(new Set());
    }
  }, [adoTypeFilter]);

  const adoFiltersActive =
    adoStatusFilter !== 'all'
    || adoTypeFilter !== 'all'
    || (cloudAgentEnabled && adoCloudFilter !== 'all')
    || adoSearch.trim() !== '';

  const clearAdoFilters = () => {
    setAdoStatusFilter('all');
    setAdoTypeFilter('all');
    setAdoCloudFilter('all');
    setAdoSearch('');
  };

  if ((usesAppNativeRequirements || showBoardAssigned) && selectedProject) {
    return (
      <div className={styles.container} {...{ 'data-testid': 'my-work-page' }}>
        <div className={styles.header} {...{ 'data-testid': 'my-work-header' }}>
          <h1 className={styles.title}>My Work</h1>
          <p className={styles.subtitle}>
            {usesAppNativeRequirements
              ? 'Approved PRD features and Work Board assignments'
              : 'Work Board items assigned to you'}
          </p>
        </div>
        <AssignedBacklogSection project={selectedProject} />
        {showBoardAssigned && <BoardAssignedSection project={selectedProject} />}
        {usesAppNativeRequirements && (
          <section
            className={styles.section}
            aria-labelledby="feature-backlog-heading"
            {...{ 'data-testid': 'my-work-feature-backlog-section' }}
          >
            <div className={styles['section-header']}>
              <h2 id="feature-backlog-heading">Feature Backlog</h2>
              <p>Approved PRD features</p>
            </div>
            <ApexBacklogView project={selectedProject} activeSessions={activeSessions ?? []} />
          </section>
        )}
      </div>
    );
  }

  return (
    <div className={styles.container} {...{ 'data-testid': 'my-work-page' }}>
      <div className={styles.header} {...{ 'data-testid': 'my-work-header' }}>
        <h1 className={styles.title}>My Work</h1>
        <p className={styles.subtitle}>Work items assigned to you</p>
      </div>

      {selectedProject && <AssignedBacklogSection project={selectedProject} />}

      {isLoading && <div className={styles.loading}>Loading assigned work items...</div>}
      {error && <div className={styles.error}>Failed to load work items: {error.message}</div>}
      {!isLoading && !error && ((!workItems || workItems.length === 0) ? (
        <div className={styles.empty} {...{ 'data-testid': 'my-work-empty' }}>
          No active work items assigned to you.
        </div>
      ) : (
        <>
          <div className={`${styles['filters-row']} ${styles['ado-filters-row']}`}>
            <div
              className={styles.filters}
              role="toolbar"
              aria-label="Filter assigned work items"
              {...{ 'data-testid': 'my-work-ado-filters' }}
            >
              <div
                className={styles['filter-group']}
                role="group"
                aria-label="Filter by work item state"
                {...{ 'data-testid': 'my-work-ado-status-filters' }}
              >
                {ADO_STATUS_FILTERS.map(({ id, label, title }) => (
                  <button
                    key={id}
                    type="button"
                    className={`${styles['filter-pill']}${adoStatusFilter === id ? ` ${styles['filter-pill-active']}` : ''}`}
                    aria-pressed={adoStatusFilter === id}
                    title={
                      id === 'in_pr' && cloudAgentEnabled
                        ? 'In Pull Request, or a cloud run with an open pull request'
                        : title
                    }
                    onClick={() => setAdoStatusFilter(id)}
                    {...{ 'data-testid': `my-work-ado-status-filter-${id}` }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className={styles['filter-divider']} aria-hidden="true" />
              <div
                className={styles['filter-group']}
                role="group"
                aria-label="Filter by work item type"
                {...{ 'data-testid': 'my-work-ado-type-filters' }}
              >
                <span className={styles['filter-group-label']}>Type</span>
                {ADO_TYPE_FILTERS.map(({ id, label, title }) => (
                  <button
                    key={id}
                    type="button"
                    className={`${styles['filter-pill']}${adoTypeFilter === id ? ` ${styles['filter-pill-active']}` : ''}`}
                    aria-pressed={adoTypeFilter === id}
                    title={title}
                    onClick={() => setAdoTypeFilter(id)}
                    {...{ 'data-testid': `my-work-ado-type-filter-${id}` }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {
                // @feature-flag:my-work-cloud-agent start winner=enabled
                cloudAgentEnabled ? (
                  // @feature-flag:my-work-cloud-agent enabled-start
                  <>
                    <span className={styles['filter-divider']} aria-hidden="true" />
                    <div
                      className={styles['filter-group']}
                      role="group"
                      aria-label="Filter by cloud agent run"
                      {...{ 'data-testid': 'my-work-ado-cloud-filters' }}
                    >
                      <span className={styles['filter-group-label']}>Cloud agent</span>
                      {ADO_CLOUD_FILTERS.map(({ id, label, title }) => (
                        <button
                          key={id}
                          type="button"
                          className={`${styles['filter-pill']}${adoCloudFilter === id ? ` ${styles['filter-pill-active']}` : ''}`}
                          aria-pressed={adoCloudFilter === id}
                          title={title}
                          onClick={() => setAdoCloudFilter(id)}
                          {...{ 'data-testid': `my-work-ado-cloud-filter-${id}` }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </>
                  // @feature-flag:my-work-cloud-agent enabled-end
                ) : (
                  // @feature-flag:my-work-cloud-agent disabled-start
                  null
                  // @feature-flag:my-work-cloud-agent disabled-end
                )
                // @feature-flag:my-work-cloud-agent end
              }
              {adoFiltersActive ? (
                <button
                  type="button"
                  className={styles['clear-filters-btn']}
                  onClick={clearAdoFilters}
                  {...{ 'data-testid': 'my-work-ado-clear-filters' }}
                >
                  Clear
                </button>
              ) : null}
            </div>
            <div className={styles['search-wrap']}>
              <svg
                className={styles['search-icon']}
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="6.5" cy="6.5" r="4.5" />
                <line x1="10" y1="10" x2="14" y2="14" />
              </svg>
              <input
                className={styles['search-input']}
                type="search"
                placeholder="Search title or ID…"
                value={adoSearch}
                onChange={(event) => setAdoSearch(event.target.value)}
                aria-label="Search work items by title or ID"
                {...{ 'data-testid': 'my-work-ado-search-input' }}
              />
            </div>
          </div>
          {visibleWorkItems.length === 0 ? (
            <div className={styles.empty} {...{ 'data-testid': 'my-work-ado-no-matches' }}>
              <p className={styles['empty-copy']}>No work items match your search or filters.</p>
              <button
                type="button"
                className={styles['clear-filters-btn']}
                onClick={clearAdoFilters}
                {...{ 'data-testid': 'my-work-ado-empty-clear' }}
              >
                Clear filters
              </button>
            </div>
          ) : (
        <div className={styles.list} {...{ 'data-testid': 'my-work-work-items-list' }}>
          {workItemStacks.map((stack) => {
            const stackKey = stack.feature?.id ?? stack.children[0]?.id;
            const grouped = Boolean(stack.feature && stack.children.length > 0);

            const renderRow = (item: AssignedWorkItem, extraMeta?: React.ReactNode) => {
              const cloudSession = cloudSessionByWorkItem.get(item.id);
              return (
                <div className={styles['row-main']}>
                  <span className={`${styles['type-pill']} ${workItemTypeBadgeClass(item.workItemType)}`}>
                    {workItemTypeAbbrev(item.workItemType)}
                  </span>
                  <div className={styles['item-info']}>
                    <span className={styles['item-title']}>{item.title}</span>
                    <div className={styles['item-meta']}>
                      <span className={styles['item-id']}>#{item.id}</span>
                      <span className={`${styles['state-badge']} ${workItemStateClass(item.state)}`}>
                        {item.state}
                      </span>
                      {item.groupingOnly ? (
                        <span className={styles['grouping-note']}>Not assigned to you</span>
                      ) : null}
                      {extraMeta}
                    </div>
                  </div>
                  <div className={styles['item-actions']}>
                    {item.groupingOnly ? null : (
                      <button
                        className={styles['view-context-btn']}
                        onClick={() => setContextWorkItem(item)}
                        type="button"
                        title="Read the description, acceptance criteria, and child work items"
                        {...{ 'data-testid': `my-work-view-context-${item.id}` }}
                      >
                        View Context
                      </button>
                    )}
                    {item.groupingOnly ? null : (
                      <button
                        className={styles['view-context-btn']}
                        onClick={() => setChatWorkItem(item)}
                        type="button"
                        title="Ask questions, estimate effort, or draft a cloud agent prompt for this item"
                        {...{ 'data-testid': `my-work-ask-${item.id}` }}
                      >
                        Ask
                      </button>
                    )}
                    <CloudAgentRowAction
                      item={item}
                      project={selectedProject!}
                      activeSession={cloudSession}
                      cloudStatusPending={cloudStatusPending}
                      cloudStatusUnavailable={cloudStatusUnavailable}
                      draftCustomPrompt={launchPromptDrafts[item.id]}
                    />
                  </div>
                </div>
              );
            };

            if (!grouped) {
              const item = stack.children[0] ?? stack.feature!;
              return (
                <div
                  key={stackKey}
                  className={styles.item}
                  {...{ 'data-testid': `my-work-work-item-${item.id}` }}
                >
                  {renderRow(item)}
                </div>
              );
            }

            const feature = stack.feature!;
            const collapsed = collapsedStacks.has(feature.id);
            const childrenId = `my-work-stack-children-${feature.id}`;

            return (
              <div
                key={stackKey}
                className={`${styles.stack}${collapsed ? ` ${styles['stack-collapsed']}` : ''}`}
                {...{ 'data-testid': `my-work-work-item-stack-${stackKey}` }}
              >
                <div
                  className={`${styles.item} ${styles['stack-header']}`}
                  data-role="feature"
                  {...{ 'data-testid': `my-work-work-item-${feature.id}` }}
                >
                  <button
                    className={styles['stack-toggle']}
                    type="button"
                    onClick={() => toggleStack(feature.id)}
                    aria-expanded={!collapsed}
                    aria-controls={childrenId}
                    aria-label={`${collapsed ? 'Show' : 'Hide'} ${stack.children.length} child item${stack.children.length === 1 ? '' : 's'} of ${feature.title}`}
                    title={collapsed ? 'Show child items' : 'Hide child items'}
                    {...{ 'data-testid': `my-work-stack-toggle-${feature.id}` }}
                  >
                    <svg
                      className={`${styles['stack-chevron']}${collapsed ? '' : ` ${styles['stack-chevron-open']}`}`}
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <polyline points="6 3.5 10.5 8 6 12.5" />
                    </svg>
                  </button>
                  {renderRow(feature, <StackChildSummary items={stack.children} />)}
                </div>
                {!collapsed && (
                  <div className={styles['stack-children']} id={childrenId}>
                    {stack.children.map((item) => (
                      <div
                        key={item.id}
                        className={`${styles.item} ${styles['tree-item']}`}
                        {...{ 'data-testid': `my-work-work-item-${item.id}` }}
                      >
                        {renderRow(item)}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
            </div>
          )}
        </>
      ))}

      {contextWorkItem && (
        // data-testid-exempt — WorkItemContextModal root already sets data-testid
        <WorkItemContextModal
          project={selectedProject!}
          workItemId={contextWorkItem.id}
          title={contextWorkItem.title}
          onClose={() => setContextWorkItem(null)}
        />
      )}

      {chatWorkItem && selectedProject && (
        // data-testid-exempt — MyWorkItemChatPanel root already sets data-testid
        <MyWorkItemChatPanel
          key={chatWorkItem.id}
          project={selectedProject}
          target={{ kind: 'ado', workItemId: chatWorkItem.id }}
          title={`#${chatWorkItem.id} ${chatWorkItem.title}`}
          promptAction={
            cloudAgentEnabled
              ? {
                  label: 'Use for cloud agent',
                  doneMessage: 'Added to Start cloud agent. Open it to review the prompt before you start.',
                  onUse: (prompt) =>
                    setLaunchPromptDrafts((prev) => ({ ...prev, [chatWorkItem.id]: prompt })),
                }
              : {
                  label: 'Copy prompt',
                  doneMessage: 'Prompt copied. Paste it into your Cursor chat.',
                  onUse: (prompt) => copyToClipboard(prompt),
                }
          }
          onClose={() => setChatWorkItem(null)}
        />
      )}
    </div>
  );
};
