import React, { useEffect, useState } from 'react';
import { apiFetch } from '../utils/apiFetch';
import { buildCursorPromptDeeplink } from '../utils/cursorDeeplink';
import {
  buildBranchCheckoutCommands,
  buildBranchContinuePrompt,
  latestCloudAgentSummary,
  type ConversationRunLike,
} from '../utils/localBranchPrompt';
import { CloudAgentContextSection } from './CloudAgentContextSection';
import styles from './StartLocalDevModal.module.css';

interface OpenBranchLocallyModalProps {
  branchName: string;
  title: string;
  workItemId?: number;
  cloudAgentId?: string | null;
  prUrl?: string | null;
  onClose: () => void;
  'data-testid'?: string;
}

function copyText(text: string): void {
  navigator.clipboard.writeText(text).catch(() => {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  });
}

/**
 * Sends the developer back to the branch a cloud agent created. It reuses the
 * work on that branch and builds no context pack.
 */
export const OpenBranchLocallyModal: React.FC<OpenBranchLocallyModalProps> = ({
  branchName,
  title,
  workItemId,
  cloudAgentId,
  prUrl,
  onClose,
  'data-testid': testId = 'open-branch-locally-modal',
}) => {
  const [copied, setCopied] = useState<'commands' | 'prompt' | null>(null);
  const [openAttempted, setOpenAttempted] = useState(false);
  const [resultSummary, setResultSummary] = useState<string | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(Boolean(cloudAgentId));

  // The cloud agent's final message is the report on its work. If the chat cannot
  // be read, the prompt still names the branch and the agent.
  useEffect(() => {
    if (!cloudAgentId) {
      setSummaryLoading(false);
      return undefined;
    }
    let cancelled = false;
    setSummaryLoading(true);
    apiFetch<ConversationRunLike[]>(
      `/api/dev-workbench/cloud-agents/${encodeURIComponent(cloudAgentId)}/conversation`,
    )
      .then((runs) => {
        if (!cancelled) setResultSummary(latestCloudAgentSummary(runs));
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setSummaryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [cloudAgentId]);

  const commands = buildBranchCheckoutCommands(branchName);
  const prompt = buildBranchContinuePrompt({
    branchName,
    title,
    workItemId,
    cloudAgentId,
    prUrl,
    resultSummary,
  });
  const { desktop, web } = buildCursorPromptDeeplink(prompt);

  const handleCopy = (kind: 'commands' | 'prompt') => {
    copyText(kind === 'commands' ? commands : prompt);
    setCopied(kind);
    window.setTimeout(() => setCopied(null), 2000);
  };

  const handleOpenInCursor = () => {
    const anchor = document.createElement('a');
    anchor.href = desktop;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setOpenAttempted(true);
  };

  return (
    <div
      className={styles.overlay}
      role="dialog"
      aria-modal="true"
      aria-labelledby="open-branch-locally-title"
      {...{ 'data-testid': testId }}
    >
      <div className={styles.modal}>
        <div className={styles.header}>
          <h2 className={styles.title} id="open-branch-locally-title">
            Continue on the cloud agent branch
          </h2>
          <button
            className={styles.closeBtn}
            onClick={onClose}
            aria-label="Close"
            type="button"
            {...{ 'data-testid': `${testId}-close` }}
          >
            ✕
          </button>
        </div>

        <div className={styles.body}>
          <div className={styles.meta}>
            <span className={styles.metaLabel}>Branch</span>
            <span className={styles.metaTitle}>
              <code>{branchName}</code>
            </span>
          </div>

          <div className={styles.primaryBlock}>
            <p className={styles.lead}>
              The cloud agent&apos;s work is already on this branch. Check it out in your local clone,
              then open Cursor with a prompt that continues from it. Nothing is rebuilt or copied
              into your repo.
            </p>
            <button
              type="button"
              className={styles.btnPrimary}
              onClick={handleOpenInCursor}
              {...{ 'data-testid': `${testId}-open-cursor` }}
            >
              Open in Cursor
            </button>
            {summaryLoading ? (
              <p className={styles.webFallbackNote} {...{ 'data-testid': `${testId}-summary-loading` }}>
                Reading the cloud agent&apos;s report…
              </p>
            ) : null}
            {openAttempted ? (
              <p className={styles.webFallbackNote}>
                Cursor didn&apos;t open?{' '}
                <a
                  href={web}
                  target="_blank"
                  rel="noopener noreferrer"
                  {...{ 'data-testid': `${testId}-web-link` }}
                >
                  Use the web link instead
                </a>
              </p>
            ) : null}
          </div>

          <div className={styles.promptBox}>
            <pre className={styles.promptText}>{commands}</pre>
            <button
              type="button"
              className={`${styles.copyBtn}${copied === 'commands' ? ` ${styles.copied}` : ''}`}
              onClick={() => handleCopy('commands')}
              {...{ 'data-testid': `${testId}-copy-commands` }}
            >
              {copied === 'commands' ? '✓ Copied' : 'Copy git commands'}
            </button>
          </div>

          {cloudAgentId ? (
            <CloudAgentContextSection
              cloudAgentId={cloudAgentId}
              itemId={cloudAgentId}
              defaultOpen
            />
          ) : null}

          <details className={styles.promptDetails}>
            <summary className={styles.sectionLabel}>Preview kickoff prompt</summary>
            <div className={styles.promptBox}>
              <pre className={styles.promptText}>{prompt}</pre>
              <button
                type="button"
                className={`${styles.copyBtn}${copied === 'prompt' ? ` ${styles.copied}` : ''}`}
                onClick={() => handleCopy('prompt')}
                {...{ 'data-testid': `${testId}-copy-prompt` }}
              >
                {copied === 'prompt' ? '✓ Copied' : 'Copy prompt'}
              </button>
            </div>
          </details>
        </div>

        <div className={styles.footer}>
          <button
            type="button"
            className={styles.btnCancel}
            onClick={onClose}
            {...{ 'data-testid': `${testId}-footer-close` }}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};

export default OpenBranchLocallyModal;
