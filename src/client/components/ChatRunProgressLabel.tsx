import React, { useEffect, useState } from 'react';
import type { AgentRunPhase } from '../../shared/types/chat';
import { friendlyChatProgressLabel, friendlyToolActivityLabel } from '../../shared/utils/chatProgressCopy';
import type { ToolProgress } from '../hooks/useChatStream';

const SHOW_ELAPSED_AFTER_SECONDS = 3;
const TOOL_LABEL_HOLD_MS = 600;

export interface ChatRunProgressLabelProps {
  /** Label shown when no tool is running (and always while queued or dispatched). */
  fallbackLabel: string;
  progressPhase: AgentRunPhase | null;
  toolProgress: ToolProgress[];
  /** Optional turn start timestamp (ms) so elapsed time survives temporary unmounts. */
  turnStartedAt?: number | null;
}

/**
 * Progress line under a chat spinner: the current step, time since the agent
 * started working, and how many steps it has taken. Queued and dispatched keep
 * their single-word status, and their wait is not counted.
 */
export const ChatRunProgressLabel: React.FC<ChatRunProgressLabelProps> = ({
  fallbackLabel,
  progressPhase,
  toolProgress,
  turnStartedAt = null,
}) => {
  const waiting = progressPhase === 'queued' || progressPhase === 'dispatched';
  const [startedAt, setStartedAt] = useState(() => turnStartedAt ?? Date.now());
  const [now, setNow] = useState(() => Date.now());
  const [wasWaiting, setWasWaiting] = useState(waiting);
  const [heldToolLabel, setHeldToolLabel] = useState<string | null>(null);

  if (wasWaiting !== waiting) {
    setWasWaiting(waiting);
    if (!waiting) setStartedAt(now);
  }

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  const running = [...toolProgress].reverse().find((tool) => tool.status === 'running');
  const activeToolLabel = running
    ? friendlyToolActivityLabel(running.toolName, running.args)
    : null;

  useEffect(() => {
    if (activeToolLabel) {
      setHeldToolLabel(activeToolLabel);
      return;
    }
    if (!heldToolLabel) return;
    const timer = window.setTimeout(() => setHeldToolLabel(null), TOOL_LABEL_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [activeToolLabel, heldToolLabel]);

  if (waiting) {
    return <>{friendlyChatProgressLabel(fallbackLabel, progressPhase)}</>;
  }

  const label =
    activeToolLabel ??
    heldToolLabel ??
    friendlyChatProgressLabel(fallbackLabel, progressPhase);
  const parts = [label];
  const seconds = Math.floor((now - startedAt) / 1_000);
  if (seconds >= SHOW_ELAPSED_AFTER_SECONDS) parts.push(`${seconds}s`);
  if (toolProgress.length > 0) {
    parts.push(`${toolProgress.length} ${toolProgress.length === 1 ? 'step' : 'steps'}`);
  }
  return <>{parts.join(' · ')}</>;
};
