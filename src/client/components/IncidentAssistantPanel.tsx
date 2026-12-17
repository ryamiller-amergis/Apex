import React, { useCallback, useState } from 'react';
import { useAgentChatSession } from '../hooks/useAgentChatSession';
import { useHarnessModelPicker } from '../hooks/useHarnessModelPicker';
import { useIncidentAssistantThread } from '../hooks/useIncidentTriage';
import { AgentHarnessPanel } from './agentChat';
import { IncidentAssistantProposals } from './IncidentAssistantProposals';
import styles from './IncidentAssistantPanel.module.css';

const INCIDENT_ASSISTANT_SUGGESTIONS = [
  'Give me more detail on the next action',
  'What evidence supports this verdict?',
  'What should Product Support tell the reporter?',
] as const;

export interface IncidentAssistantPanelProps {
  project: string;
  incidentId: string;
  'data-testid'?: string;
}

export const IncidentAssistantPanel: React.FC<IncidentAssistantPanelProps> = ({
  project,
  incidentId,
  'data-testid': dataTestId = 'incident-assistant-panel',
}) => {
  const [draft, setDraft] = useState('');
  const thread = useIncidentAssistantThread(project, incidentId);
  const threadId = thread.data?.threadId ?? null;
  const session = useAgentChatSession(threadId, { harnessArea: 'incident-triage-assistant' });
  const modelPicker = useHarnessModelPicker();

  const handleSend = useCallback(async (text: string) => {
    const message = text.trim();
    if (!message) return false;
    return session.send(message, { model: modelPicker.model });
  }, [modelPicker.model, session]);

  if (thread.isError) {
    return (
      <p className={styles.error} role="alert" {...{ 'data-testid': 'incident-assistant-thread-error' }}>
        {thread.error.message}
      </p>
    );
  }

  return (
    <div className={styles.panel} {...{ 'data-testid': dataTestId }}>
      <AgentHarnessPanel
        area="incident-triage-assistant"
        session={session}
        testIdPrefix="incident-assistant"
        draft={draft}
        onDraftChange={setDraft}
        onSend={handleSend}
        fallbackProgressLabel="Starting agent…"
        slots={{
          proposal: threadId ? (
            <IncidentAssistantProposals
              project={project}
              incidentId={incidentId}
              threadId={threadId}
              isRunning={Boolean(session.isRunning)}
            />
          ) : undefined,
        }}
        emptyState={(
          <div className={styles.welcome}>
            <p className={styles.welcomeText}>
              Ask about this incident. Apex answers from the stored analysis and reads MaxView code when needed.
            </p>
            <div className={styles.suggestions}>
              {INCIDENT_ASSISTANT_SUGGESTIONS.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  className={styles.suggestion}
                  onClick={() => setDraft(suggestion)}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        )}
        composer={{
          ...modelPicker,
          disabled: !threadId,
          placeholder: threadId ? 'Ask about this incident… (Enter to send)' : 'Starting assistant…',
        }}
        {...{ 'data-testid': 'incident-assistant-harness-panel' }}
      />
    </div>
  );
};
