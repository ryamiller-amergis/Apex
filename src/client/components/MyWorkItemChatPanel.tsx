import React, { useCallback, useState } from 'react';
import { useAgentChatSession } from '../hooks/useAgentChatSession';
import { useHarnessModelPicker } from '../hooks/useHarnessModelPicker';
import { useClearMyWorkItemChat, useMyWorkItemChatThread } from '../hooks/useMyWorkItemChat';
import { AgentHarnessPanel, AgentPanelShell } from './agentChat';
import type { MyWorkItemChatRef } from '../../shared/types/devWorkbench';
import { extractMyWorkLaunchPrompt } from '../../shared/utils/myWorkItemLaunchPrompt';
import styles from './MyWorkItemChatPanel.module.css';

const SUGGESTIONS = [
  'What does this item ask for?',
  'Estimate the coding effort and name the files you read.',
  'Draft a custom prompt for the cloud agent.',
] as const;

export interface MyWorkItemChatPromptAction {
  /** Button label shown under a reply that contains a drafted prompt. */
  label: string;
  /** Status text shown after the prompt is used. */
  doneMessage: string;
  onUse: (prompt: string) => void;
}

export interface MyWorkItemChatPanelProps {
  project: string;
  /** The My Work row this chat is about. */
  target: MyWorkItemChatRef;
  /** Row title shown under the panel header. */
  title: string;
  promptAction: MyWorkItemChatPromptAction;
  onClose: () => void;
}

export const MyWorkItemChatPanel: React.FC<MyWorkItemChatPanelProps> = ({
  project,
  target,
  title,
  promptAction,
  onClose,
}) => {
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmingClear, setConfirmingClear] = useState(false);

  const threadQuery = useMyWorkItemChatThread(project, target, true);
  const threadId = threadQuery.data?.threadId ?? null;
  const session = useAgentChatSession(
    threadId,
    threadQuery.data?.transport === 'legacy' ? {} : { harnessArea: 'my-work-item' },
  );
  const modelPicker = useHarnessModelPicker();
  const isCreating = threadQuery.isPending;
  const clearChat = useClearMyWorkItemChat(project, target);

  const handleClear = useCallback(async () => {
    if (!threadId) return;
    try {
      await clearChat.mutateAsync(threadId);
      setConfirmingClear(false);
      setDraft('');
      setNotice('Chat cleared. Ask a new question.');
    } catch (err) {
      setConfirmingClear(false);
      setNotice(err instanceof Error ? err.message : 'Could not clear the chat.');
    }
  }, [clearChat, threadId]);

  const handleSend = useCallback(async (textFromHarness: string) => {
    const text = textFromHarness.trim();
    if (!text) return false;
    return session.send(text, { model: modelPicker.model });
  }, [modelPicker.model, session]);

  const handleUsePrompt = useCallback((prompt: string) => {
    promptAction.onUse(prompt);
    setNotice(promptAction.doneMessage);
  }, [promptAction]);

  const emptyState = (
    <div className={styles.empty} {...{ 'data-testid': 'my-work-item-chat-empty' }}>
      <p className={styles.emptyText}>
        Ask about this item. Apex reads the latest work item details with each message.
      </p>
      <div className={styles.suggestions}>
        {SUGGESTIONS.map((suggestion, index) => (
          <button
            key={suggestion}
            type="button"
            className={styles.suggestion}
            data-testid={`my-work-item-chat-suggestion-${index}`}
            onClick={() => setDraft(suggestion)}
          >
            {suggestion}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <div {...{ 'data-testid': 'my-work-item-chat-panel' }}>
      <AgentPanelShell
        title="Ask about this item"
        ariaLabel="Work item chat"
        onClose={onClose}
        closeAriaLabel="Close work item chat"
        closeTestId="my-work-item-chat-close-btn"
      >
        <div className={styles.subheader} title={title}>{title}</div>
        {threadId ? (
          <div className={styles.clearRow}>
            {confirmingClear ? (
              <>
                <span className={styles.clearText}>Delete this chat and all its messages?</span>
                <button
                  type="button"
                  className={styles.clearConfirm}
                  disabled={clearChat.isPending}
                  onClick={() => { void handleClear(); }}
                  {...{ 'data-testid': 'my-work-item-chat-clear-confirm-btn' }}
                >
                  Delete chat
                </button>
                <button
                  type="button"
                  className={styles.clearButton}
                  onClick={() => setConfirmingClear(false)}
                  {...{ 'data-testid': 'my-work-item-chat-clear-cancel-btn' }}
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                className={styles.clearButton}
                disabled={session.isRunning || clearChat.isPending}
                onClick={() => setConfirmingClear(true)}
                {...{ 'data-testid': 'my-work-item-chat-clear-btn' }}
              >
                Clear chat
              </button>
            )}
          </div>
        ) : null}
        {threadQuery.isError ? (
          <div className={styles.error} role="alert" {...{ 'data-testid': 'my-work-item-chat-error' }}>
            {threadQuery.error.message}
          </div>
        ) : null}
        {notice ? (
          <div className={styles.notice} role="status" {...{ 'data-testid': 'my-work-item-chat-notice' }}>
            {notice}
          </div>
        ) : null}
        <AgentHarnessPanel
          area="my-work-item"
          session={session}
          testIdPrefix="my-work-item-chat"
          draft={draft}
          onDraftChange={setDraft}
          onSend={handleSend}
          slots={{
            messageActions: (item) => {
              if (item.role !== 'agent') return null;
              const prompt = extractMyWorkLaunchPrompt(item.text);
              if (!prompt) return null;
              return (
                <button
                  type="button"
                  className={styles.usePrompt}
                  onClick={() => handleUsePrompt(prompt)}
                  {...{ 'data-testid': `my-work-item-chat-use-prompt-${item.id}` }}
                >
                  {promptAction.label}
                </button>
              );
            },
          }}
          fallbackProgressLabel="Starting agent…"
          emptyState={emptyState}
          composer={{
            ...modelPicker,
            disabled: isCreating || !threadId,
            placeholder: isCreating
              ? 'Opening chat…'
              : threadQuery.isError
                ? 'Chat unavailable'
                : 'Ask about this item… (Enter to send)',
          }}
        />
      </AgentPanelShell>
    </div>
  );
};

export default MyWorkItemChatPanel;
