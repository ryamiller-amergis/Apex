/**
 * The step panel docked over the bottom of the live run graph. Collapsed, it is one line: what the
 * step is, how long it has run, and what it is doing now or why it failed. Expanded, it shows the
 * step's log and its input and output.
 */
import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Clock, Loader2, Maximize2, Minimize2, X } from 'lucide-react';
import { PLAYBOOK_GATE_NOTE_MAX } from '../../shared/types/playbook';
import type {
  PlaybookStepRun,
  PlaybookSuspensionDetail,
} from '../../shared/types/playbook';
import {
  useInteractiveAgentDecision,
  useInteractiveAgentTurn,
  usePlaybookGateDecision,
  usePlaybookStepActivity,
} from '../hooks/usePlaybookRuns';
import { isInteractiveTaskDraft } from '../../shared/utils/playbookAgentTask';
import { MarkdownWithMermaid } from './MarkdownWithMermaid';
import { readableMarkdown } from '../utils/htmlToMarkdown';
import { stepStatusLabel } from './playbookStatusFormat';
import { stepMeta } from './playbookStepCatalog';
import {
  LIVE_STATUSES,
  StatusIcon,
  StepDetails,
  StepLog,
  duration,
  stepFailureReason,
  useNow,
} from './PlaybookStepDetailDrawer';
import styles from './PlaybookLiveStepPanel.module.css';

interface PlaybookLiveStepPanelProps {
  project: string;
  runId: string;
  step: PlaybookStepRun;
  suspension?: PlaybookSuspensionDetail | null;
  /** The agent report this approval is about, when an earlier step saved one. */
  report?: string | null;
  /** Pending while the graph is still loading. Unavailable when the graph failed to load. */
  reportStatus?: 'pending' | 'ready' | 'unavailable' | 'load-failed';
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onClose: () => void;
  'data-testid'?: string;
}

export const PlaybookLiveStepPanel: React.FC<PlaybookLiveStepPanelProps> = ({
  project,
  runId,
  step,
  suspension,
  report = null,
  reportStatus = 'ready',
  expanded,
  onExpandedChange,
  onClose,
  'data-testid': testId = 'playbook-live-step-panel',
}) => {
  const [tab, setTab] = useState<'log' | 'details'>('log');
  // A chat keeps the log and the input and output out of the way until the assignee asks for them.
  const [detailOpen, setDetailOpen] = useState(false);
  const live = LIVE_STATUSES.includes(step.status);
  const now = useNow(live);
  const meta = stepMeta(step.stepType);
  const Icon = meta.icon;
  const isAgent = step.stepType === 'cursor-agent';
  const activity = usePlaybookStepActivity(project, runId, isAgent ? step.id : null, live);
  const failure = stepFailureReason(step);
  const deciding = step.stepType === 'approval-gate'
    && step.status === 'suspended'
    && suspension?.stepId === step.stepId
    && suspension.reason === 'approval_gate';
  const decision = usePlaybookGateDecision(project, runId, step.id);
  const [gateNote, setGateNote] = useState('');
  const decideGate = (value: 'approved' | 'rejected') => decision.mutate({
    decision: value,
    ...(gateNote.trim() ? { comment: gateNote.trim() } : {}),
  });
  const gateSubject = deciding && typeof step.inputInline?.subject === 'string' ? step.inputInline.subject : '';
  // An Agent task is one step type; the chat draft on its row marks one that runs an interactive Skill.
  const chatting = isAgent && isInteractiveTaskDraft(step.outputInline) && step.status === 'suspended';
  const nowDoing = live && !(chatting && !step.agentRunId) ? activity.data?.agentRun?.label ?? null : null;
  // A chat needs room for the proposal, the message box and the log, so it opens large.
  const [maximized, setMaximized] = useState(chatting);
  // The step runs for a moment before it parks as a chat, so the panel can mount before `chatting`.
  const wasChatting = useRef(chatting);
  useEffect(() => {
    if (chatting && !wasChatting.current) setMaximized(true);
    wasChatting.current = chatting;
  }, [chatting]);
  const large = expanded && maximized;
  const split = large && (chatting || deciding);
  const [chatMessage, setChatMessage] = useState('');
  const interactiveTurn = useInteractiveAgentTurn(project, runId, step.id);
  const interactiveDecision = useInteractiveAgentDecision(project, runId, step.id);
  const draft = chatting && step.outputInline && typeof step.outputInline === 'object'
    ? step.outputInline
    : null;
  const proposalText = typeof draft?.proposalText === 'string' ? draft.proposalText : '';
  const proposalReport = typeof draft?.proposalReportMd === 'string' ? draft.proposalReportMd : '';
  const handoff = Boolean(draft?.handoffToGate);
  const proposalOk = draft?.proposalOk === true;
  const proposalReason = typeof draft?.proposalReason === 'string' ? draft.proposalReason : '';
  const lastTurnError = typeof draft?.lastTurnError === 'string' ? draft.lastTurnError : '';
  const turnCount = typeof draft?.turnCount === 'number' ? draft.turnCount : 0;
  const messages = chatting ? activity.data?.conversation ?? [] : [];
  const openingPrompt = step.inputInline?.proposalKind && typeof step.inputInline.prompt === 'string'
    ? step.inputInline.prompt.trim() : '';
  const firstMessage = messages[0];
  const conversation = openingPrompt && firstMessage?.role === 'user' && firstMessage.text === openingPrompt
    ? messages.slice(1) : messages;
  const agentWorking = Boolean(step.agentRunId) || interactiveTurn.isPending;
  // A finished turn with no proposal is the agent asking or talking, not a result to approve.
  const asking = chatting && turnCount > 0 && !proposalText && !lastTurnError && !agentWorking;
  const threadRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    const thread = threadRef.current;
    if (thread) thread.scrollTop = thread.scrollHeight;
  }, [conversation.length, agentWorking]);

  const canSend = !interactiveTurn.isPending && Boolean(chatMessage.trim()) && !step.agentRunId;
  const send = () => {
    if (!canSend) return;
    interactiveTurn.mutate(chatMessage, { onSuccess: () => setChatMessage('') });
  };
  // Rejecting sends the typed text as the feedback for the next turn, so it needs text and a proposal.
  const canReject = Boolean(proposalText) && Boolean(chatMessage.trim()) && !agentWorking && !interactiveDecision.isPending;
  const reject = () => {
    if (!canReject) return;
    interactiveDecision.mutate({ decision: 'rejected', feedback: chatMessage }, { onSuccess: () => setChatMessage('') });
  };

  useEffect(() => {
    if (!expanded) return undefined;
    const shrink = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (maximized) setMaximized(false);
      else onExpandedChange(false);
    };
    window.addEventListener('keydown', shrink);
    return () => window.removeEventListener('keydown', shrink);
  }, [expanded, maximized, onExpandedChange]);

  const toggleDetail = (value: 'log' | 'details') => {
    if (detailOpen && tab === value) {
      setDetailOpen(false);
      return;
    }
    setTab(value);
    setDetailOpen(true);
  };

  const toggleLarge = () => {
    if (large) {
      setMaximized(false);
      return;
    }
    setMaximized(true);
    if (!expanded) onExpandedChange(true);
  };

  return (
    <section
      className={`${styles.panel} ${expanded ? styles.panelExpanded : ''} ${large ? styles.panelMaximized : ''}`}
      data-status={step.status}
      aria-label={`${step.title ?? meta.title} ${step.stepId}`}
      {...{ 'data-testid': testId }}
    >
      <div className={styles.bar}>
        <button
          type="button"
          className={styles.summary}
          onClick={() => onExpandedChange(!expanded)}
          aria-expanded={expanded}
          {...{ 'data-testid': 'playbook-live-step-panel-toggle' }}
        >
          <span className={styles.icon} data-group={meta.group} aria-hidden>
            <Icon size={16} strokeWidth={2} />
          </span>
          <span className={styles.heading}>
            <span className={styles.titleRow}>
              <span className={styles.title}>{step.title ?? meta.title}</span>
              <span className={styles.stepId}>{step.title ? `${meta.title} · ${step.stepId}` : step.stepId}</span>
              <span className={styles.statusPill} data-status={step.status}>
                <StatusIcon status={step.status} size={12} />
                {stepStatusLabel(step.status)}
              </span>
              {step.startedAt ? (
                <span className={styles.elapsed}>
                  <Clock size={12} aria-hidden /> {duration(step.startedAt, step.completedAt, now)}
                </span>
              ) : null}
            </span>
            {failure ? (
              <span className={styles.subline} data-tone="error">{failure}</span>
            ) : nowDoing ? (
              <span className={styles.subline} data-tone="live">
                <Loader2 size={12} aria-hidden className={styles.spin} /> {nowDoing}
              </span>
            ) : (
              <span className={styles.subline}>
                {expanded ? 'Click to collapse' : 'Click to see the log and details'}
              </span>
            )}
          </span>
          <span className={styles.chevron} aria-hidden>
            {expanded ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
          </span>
        </button>
        <button
          type="button"
          className={styles.close}
          onClick={toggleLarge}
          aria-label={large ? 'Make the step panel smaller' : 'Make the step panel fill the page'}
          title={large ? 'Smaller (Esc)' : 'Fill the page'}
          aria-pressed={large}
          {...{ 'data-testid': 'playbook-live-step-panel-maximize' }}
        >
          {large ? <Minimize2 size={15} aria-hidden /> : <Maximize2 size={15} aria-hidden />}
        </button>
        <button
          type="button"
          className={styles.close}
          onClick={onClose}
          aria-label="Close step panel"
          {...{ 'data-testid': 'playbook-live-step-panel-close' }}
        >
          <X size={15} aria-hidden />
        </button>
      </div>

      {expanded ? (
        <div
          className={styles.content}
          data-split={split ? 'true' : undefined}
          data-chat={chatting ? 'true' : undefined}
          data-detail={chatting && detailOpen ? 'true' : undefined}
        >
          {chatting || deciding ? (
            <div className={styles.side}>
              {chatting ? (
                <div className={styles.decision} {...{ 'data-testid': 'playbook-interactive-chat' }}>
                  <div className={styles.chatHeader}>
                    <p className={styles.decisionLead}>
                      {handoff ? 'Chat with the agent. The next approval gate reviews the finished proposal.'
                        : 'Chat with the agent, then approve a result that passes its checks.'}
                    </p>
                    <div className={styles.detailToggles} role="group" aria-label="Show step detail">
                      {([['log', 'Log'], ['details', 'Input and output']] as const).map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          className={styles.detailToggle}
                          aria-pressed={detailOpen && tab === value}
                          onClick={() => toggleDetail(value)}
                          {...{ 'data-testid': `playbook-live-step-panel-tab-${value}` }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <ol
                    ref={threadRef}
                    className={styles.chatThread}
                    aria-label="Conversation"
                    {...{ 'data-testid': 'playbook-interactive-conversation' }}
                  >
                    {conversation.length === 0 && !agentWorking ? (
                      <li className={styles.chatEmpty}>No messages yet. The agent starts from the step prompt.</li>
                    ) : null}
                    {conversation.map((entry) => (
                      <li key={entry.id} className={styles.chatMessage} data-role={entry.role}>
                        <span className={styles.chatAuthor}>{entry.role === 'user' ? 'Assignee' : 'Agent'}</span>
                        <div className={styles.chatBubble}>
                          {entry.role === 'agent' ? <MarkdownWithMermaid content={entry.text} /> : entry.text}
                        </div>
                      </li>
                    ))}
                    {agentWorking ? (
                      <li className={styles.chatMessage} data-role="agent" aria-label="The agent is working">
                        <span className={styles.chatAuthor}>Agent</span>
                        <div className={`${styles.chatBubble} ${styles.chatWorking}`}>
                          <Loader2 size={13} aria-hidden className={styles.spin} /> Working on a reply…
                        </div>
                      </li>
                    ) : null}
                  </ol>
                  {proposalText ? (
                    <div className={styles.proposal}>
                      <span className={styles.proposalLabel}>{handoff ? 'Draft proposal' : 'Proposal to approve'}</span>
                      {proposalReport ? (
                        <div className={`${styles.decisionReport} ${styles.decisionReportRendered}`}>
                          <MarkdownWithMermaid content={proposalReport} />
                        </div>
                      ) : <pre className={styles.decisionReport}>{proposalText}</pre>}
                    </div>
                  ) : null}
                  {asking ? (
                    <p className={styles.decisionMissing} role="status" {...{ 'data-testid': 'playbook-interactive-asking' }}>
                      {handoff ? 'Reply to the agent in the box below.'
                        : 'Agent is asking. Reply in the box below. Approve turns on when the agent sends a result marked ready for approval.'}
                    </p>
                  ) : null}
                  {(proposalText || handoff) && proposalReason && turnCount > 0 ? (
                    <p className={styles.decisionError} role="alert">{proposalReason}</p>
                  ) : null}
                  {lastTurnError ? <p className={styles.decisionError} role="alert">{lastTurnError}</p> : null}
                  <label className={styles.decisionLead}>
                      Message
                      <textarea
                        value={chatMessage}
                        onChange={(event) => setChatMessage(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                            event.preventDefault();
                            send();
                          }
                        }}
                        placeholder={proposalReport ? 'Type what to change, then select Request changes.'
                          : !handoff && proposalText ? 'Ctrl+Enter to send. To reject, type what to change, then press Reject.'
                            : 'Ctrl+Enter to send'}
                        aria-label="Message to the agent"
                        {...{ 'data-testid': 'playbook-interactive-message' }}
                      />
                    </label>
                  <div className={styles.decisionActions}>
                    <button
                      type="button"
                      className={styles.approve}
                      disabled={!canSend}
                      onClick={send}
                      {...{ 'data-testid': 'playbook-interactive-send' }}
                    >
                      {interactiveTurn.isPending || step.agentRunId ? 'Working…' : 'Send'}
                    </button>
                    {!handoff && <>
                      <button
                        type="button"
                        className={styles.approve}
                        disabled={interactiveDecision.isPending || agentWorking || !proposalOk}
                        onClick={() => interactiveDecision.mutate({ decision: 'approved' })}
                        {...{ 'data-testid': 'playbook-interactive-approve' }}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        className={styles.reject}
                        disabled={!canReject}
                        onClick={reject}
                        title={proposalText && !chatMessage.trim() ? 'Type what to change first' : undefined}
                        {...{ 'data-testid': 'playbook-interactive-reject' }}
                      >
                        {proposalReport ? 'Request changes' : 'Reject and send feedback'}
                      </button>
                    </>}
                  </div>
                  {interactiveTurn.isError ? (
                    <p className={styles.decisionError} role="alert">{interactiveTurn.error.message}</p>
                  ) : null}
                  {interactiveDecision.isError ? (
                    <p className={styles.decisionError} role="alert">{interactiveDecision.error.message}</p>
                  ) : null}
                </div>
              ) : null}
              {deciding ? (
                <div className={styles.decision} {...{ 'data-testid': 'playbook-live-step-decision' }}>
                  {gateSubject ? <p className={styles.decisionSubject}>{gateSubject}</p> : null}
                  <p className={styles.decisionLead}>
                    Read what the agent wrote, then decide. The steps after this approval decide what approve and reject do.
                  </p>
                  {report ? (
                    <div
                      className={`${styles.decisionReport} ${styles.decisionReportRendered}`}
                      {...{ 'data-testid': 'playbook-live-step-report' }}
                    >
                      <MarkdownWithMermaid content={readableMarkdown(report)} />
                    </div>
                  ) : (
                    <p className={styles.decisionMissing}>
                      {reportStatus === 'pending'
                        ? 'Loading the finding…'
                        : reportStatus === 'unavailable'
                          ? 'The playbook graph did not load, so the finding cannot be shown yet.'
                          : reportStatus === 'load-failed'
                            ? 'The finding could not be loaded. Open the agent step to read it.'
                          : 'The agent step did not save a report, so there is nothing here to read. Open the agent step and check its log.'}
                    </p>
                  )}
                  <label className={styles.decisionNote}>
                    Note for the next steps (optional)
                    <textarea
                      value={gateNote}
                      onChange={(event) => setGateNote(event.target.value)}
                      maxLength={PLAYBOOK_GATE_NOTE_MAX}
                      placeholder="For example: Go with Option B."
                      disabled={decision.isPending}
                      {...{ 'data-testid': 'playbook-live-step-note' }}
                    />
                  </label>
                  <div className={styles.decisionActions}>
                    <button
                      type="button"
                      className={styles.approve}
                      disabled={decision.isPending}
                      onClick={() => decideGate('approved')}
                      {...{ 'data-testid': 'playbook-live-step-approve' }}
                    >
                      {decision.isPending ? 'Saving…' : 'Approve'}
                    </button>
                    <button
                      type="button"
                      className={styles.reject}
                      disabled={decision.isPending}
                      onClick={() => decideGate('rejected')}
                      {...{ 'data-testid': 'playbook-live-step-reject' }}
                    >
                      Reject
                    </button>
                  </div>
                  {decision.isError ? (
                    <p className={styles.decisionError} role="alert">{decision.error.message}</p>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
          {!chatting || detailOpen ? (
            <div className={styles.main}>
              {chatting ? null : (
                <div className={styles.tabs} role="tablist" aria-label="Step detail">
                  {([['log', 'Log'], ['details', 'Input and output']] as const).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      role="tab"
                      aria-selected={tab === value}
                      className={`${styles.tab} ${tab === value ? styles.tabActive : ''}`}
                      onClick={() => setTab(value)}
                      {...{ 'data-testid': `playbook-live-step-panel-tab-${value}` }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
              <div className={styles.body}>
                {tab === 'log' ? (
                  <StepLog key={step.id} project={project} runId={runId} step={step} suspension={suspension} />
                ) : (
                  <StepDetails key={step.id} project={project} runId={runId} step={step} suspension={suspension} />
                )}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
};

export default PlaybookLiveStepPanel;
