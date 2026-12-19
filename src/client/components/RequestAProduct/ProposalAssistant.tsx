import React, { useEffect, useRef, useState } from 'react';
import { useAddScreenshot, useProposalThread, type AdminRequestView } from '../../hooks/useProductRequestAdmin';
import { useAgentChatSession } from '../../hooks/useAgentChatSession';
import { useHarnessModelPicker } from '../../hooks/useHarnessModelPicker';
import { useSpeechInput } from '../../hooks/useSpeechInput';
import { AgentHarnessPanel } from '../agentChat/AgentHarnessPanel';
import { ScreenshotStrip } from './ScreenshotStrip';
import sheet from './ProposalWorkspace.module.css';

const SCREENSHOT_TYPES = ['image/png', 'image/jpeg'];

interface ProposalAssistantProps {
  data: AdminRequestView;
  revision: number;
  disabled: boolean;
  feedback?: string | null;
  hidden: boolean;
  preview: boolean;
  onSources: () => void;
  onTurnFinished: () => void;
  onBusy: (running: boolean) => void;
  onClose: () => void;
}

const assessmentPrompts = [
  [
    'What should we test first?',
    'Recommend the first option to test, explain why and state what would change your recommendation.',
  ],
  [
    'Compare costs and timing',
    'Update the canvas to compare setup, annual cost and time to deliver. Separate estimates from unpriced items and explain the basis.',
  ],
  [
    'What is really missing?',
    'Check the intake and approved evidence. Which question still needs the requester, and what can we decide ourselves?',
  ],
];

const draftPrompts = [
  ['Why this recommendation?', 'Why this recommendation over the alternatives? What would change it?'],
  ['Compare options on the canvas', 'Update the canvas to compare the viable options, costs, timing and missing quotes.'],
  [
    'Shorten the executive summary',
    'Propose an edit to shorten the executive summary to two sentences. Keep other sections unchanged.',
  ],
];

export const ProposalAssistant: React.FC<ProposalAssistantProps> = ({
  data,
  revision,
  disabled,
  feedback,
  hidden,
  preview,
  onSources,
  onTurnFinished,
  onBusy,
  onClose,
}) => {
  const [text, setText] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const thread = useProposalThread(data, !hidden && !preview);
  const session = useAgentChatSession(thread.data?.threadId ?? null, {
    harnessArea: 'product-intake',
  });
  const picker = useHarnessModelPicker(thread.data?.model);
  const addScreenshot = useAddScreenshot(data.id);
  const [stagedScreenshots, setStagedScreenshots] = useState<Array<{ id: string; file: File; name: string; size: number; type: string }>>([]);
  const [screenshotError, setScreenshotError] = useState<string | null>(null);
  const speech = useSpeechInput(setText);
  const stopSpeech = speech.stop;
  const lastTerminal = useRef(0);
  useEffect(() => {
    onBusy(!!session.isRunning || !!session.isInteractionBusy);
  }, [onBusy, session.isRunning, session.isInteractionBusy]);
  useEffect(() => {
    // Refresh both the private canvas and the saved draft after a turn.
    if (session.terminalRevision > lastTerminal.current) onTurnFinished();
    lastTerminal.current = session.terminalRevision;
  }, [onTurnFinished, session.terminalRevision]);

  useEffect(() => {
    if (hidden || preview || disabled) stopSpeech();
  }, [disabled, hidden, preview, stopSpeech]);

  if (preview || hidden) return null;

  const preliminary = revision === 0;
  const prompts = preliminary ? assessmentPrompts : draftPrompts;
  const latest = data.suggestions[0];
  const unavailable = !thread.data || !session.snapshotLoaded || !!session.snapshotError;
  const busy = disabled || unavailable || !session.canWrite || session.isInteractionBusy || session.isRunning || addScreenshot.isPending;
  const shortcutDisabled = busy || !!text.trim() || stagedScreenshots.length > 0;
  const approved = data.fileTextApproved && data.attachments.length > 0;
  const names = data.fileReview?.flatMap((file) =>
    file.status !== 'included' ? [] : [`${file.fileName}${file.truncated ? ' (shortened)' : ''}`],
  );
  const evidence = data.evaluationRuns[0]?.result?.evaluation?.assessment?.evidence ?? [];
  const send = async (message: string) => {
    setScreenshotError(null);
    if (stagedScreenshots.length > 0) {
      const remaining = [...stagedScreenshots];
      while (remaining.length > 0) {
        const next = remaining[0];
        try {
          await addScreenshot.mutateAsync(next.file);
          remaining.shift();
        } catch (error) {
          setStagedScreenshots(remaining);
          setScreenshotError(error instanceof Error ? error.message : 'Could not add the screenshot.');
          return;
        }
      }
      setStagedScreenshots([]);
    }
    return session.send(message || 'Please review the attached screenshot.', { model: picker.model });
  };

  /** Stage pasted or picked images in the composer; upload and read them only on Send. */
  const stageScreenshots = (files: File[]) => {
    const images = files.filter((file) => SCREENSHOT_TYPES.includes(file.type));
    setScreenshotError(images.length === 0 ? 'Attach or paste a PNG or JPEG screenshot.' : null);
    if (images.length === 0) return;
    setStagedScreenshots((prev) => [
      ...prev,
      ...images.map((file, i) => ({
        id: `${Date.now()}-${i}-${file.name}`,
        file,
        name: file.name || `screenshot-${i + 1}.png`,
        size: file.size,
        type: file.type,
      })),
    ]);
  };

  const removeStagedScreenshot = (id: string) => {
    setStagedScreenshots((prev) => prev.filter((item) => item.id !== id));
    setScreenshotError(null);
  };

  const openFilePicker = () => {
    fileInputRef.current?.click();
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.currentTarget.files ? Array.from(e.currentTarget.files) : [];
    e.currentTarget.value = '';
    if (picked.length > 0) stageScreenshots(picked);
  };

  return (
    <aside className={sheet.assistant} aria-label="Private proposal assistant" data-testid="ai-suggestion">
      <AgentHarnessPanel
        session={session}
        area="product-intake"
        testIdPrefix="product-intake-chat"
        testIds={{
          composer: 'suggestion-form',
          composerInput: 'proposal-chat-input',
          composerSend: 'proposal-chat-send',
        }}
        draft={text}
        onDraftChange={setText}
        onSend={send}
        isLoading={thread.isFetching && !thread.data}
        loadError={thread.isError ? 'Could not open private chat. You can still review and edit the proposal.' : null}
        onRetryLoad={thread.isError ? () => void thread.refetch() : undefined}
        composer={{
          ...picker,
          rows: 2,
          allowEmptySend: true,
          attachments: stagedScreenshots,
          onRemoveAttachment: removeStagedScreenshot,
          onAttachClick: openFilePicker,
          onPasteFiles: stageScreenshots,
          attachmentError: screenshotError,
          fileInput: (
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg"
              multiple
              style={{ display: 'none' }}
              onChange={handleFileInputChange}
              disabled={unavailable || addScreenshot.isPending}
              data-testid="proposal-chat-file-input"
            />
          ),
          disabled: unavailable || (disabled && !session.isRunning),
          placeholder: session.isRunning
            ? 'Send a follow-up while the agent works…'
            : preliminary
              ? 'Ask a question or update the canvas…'
              : 'Compare a scenario or request a draft edit…',
          speech: { ...speech, onToggle: () => speech.toggle(text) },
          after: (
            <>
              {session.sendError && !session.lastFailure && !session.lastReceipt && (
                <p role="alert">{session.sendError}</p>
              )}
              {addScreenshot.isPending && <p role="status">Reading screenshot…</p>}
            </>
          ),
        }}
        slots={{
          header: (
            <div className={sheet.chatHeader}>
              <div>
                <h2>Ask Apex</h2>
                <small>Private · {preliminary ? 'Assessment' : `Revision ${revision}`}</small>
                <button type="button" className={sheet.closeChat} onClick={onClose}>
                  Close
                </button>
              </div>
              <button type="button" className={sheet.link} onClick={onSources}>
                Review sources and evaluation
                {evidence.length ? ` (${evidence.length} citations)` : ''}
              </button>
              <small data-testid="ai-edit-context">
                {!approved
                  ? 'Questions and AI edits do not use attachment text.'
                  : names?.length
                    ? `Includes approved attachments: ${names.join(', ')}.`
                    : 'No approved attachment text is available.'}
              </small>
              <ScreenshotStrip requestId={data.id} screenshots={data.screenshots} />
            </div>
          ),
          composerAccessory: preliminary && session.visibleMessages?.some((message) => message.role === 'agent') ? (
            <button
              type="button"
              className={sheet.link}
              disabled={shortcutDisabled}
              onClick={() => void send('Update the proposed solution on the canvas using my latest decisions in this chat.')}
            >
              Update canvas from chat
            </button>
          ) : (!preliminary || feedback) && (
            <div className={sheet.tools}>
              {!preliminary && (
                <button
                  type="button"
                  className={sheet.link}
                  disabled={shortcutDisabled}
                  onClick={() => void send(
                    'Build or update the delivery plan in the saved draft. Preserve my latest decisions in this chat and the draft. Update related sections and estimates together.',
                  )}
                >
                  Build delivery plan
                </button>
              )}
              {feedback && (
                <button
                  type="button"
                  className={sheet.link}
                  disabled={busy}
                  onClick={() => setText('Propose an edit to address the latest requester feedback.')}
                >
                  Use requester feedback
                </button>
              )}
            </div>
          ),
          proposal: latest && ['pending', 'ready', 'failed', 'stale'].includes(latest.status) && (
            <div role="status">
              {latest.status === 'pending' && 'AI is preparing an edit…'}
              {latest.status === 'ready' && 'Review the proposed changes in the document.'}
              {latest.status === 'failed' && `The last AI edit failed. ${latest.failureDetail ?? ''}`}
              {latest.status === 'stale' && 'The draft changed. Request the edit again.'}
            </div>
          ),
        }}
        emptyState={
          <div className={sheet.prompts}>
            <p>
              {preliminary
                ? 'Ask a question here, or describe a change to update the private canvas.'
                : 'Describe a change to update the working draft. Nothing is sent until you review and send it.'}
            </p>
            {prompts.map(([label, message]) => (
              <button type="button" key={label} disabled={busy} onClick={() => void send(message)}>
                {label}
              </button>
            ))}
          </div>
        }
      />
    </aside>
  );
};
