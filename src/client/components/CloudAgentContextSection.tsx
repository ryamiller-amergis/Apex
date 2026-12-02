import React, { useEffect, useRef, useState } from 'react';
import { useCloudAgentContext } from '../hooks/useDevWorkbench';
import { copyToClipboard } from '../utils/clipboard';
import styles from './DevWorkbenchView.module.css';

interface CloudAgentContextSectionProps {
  cloudAgentId: string;
  /** Scopes the DOM ids and test ids, e.g. a work item id. */
  itemId: string | number;
  /** Load and show the context on first render instead of waiting for "View context". */
  defaultOpen?: boolean;
}

/** Readable summary of one cloud agent's work, loaded on request and copyable. */
export const CloudAgentContextSection: React.FC<CloudAgentContextSectionProps> = ({
  cloudAgentId,
  itemId,
  defaultOpen = false,
}) => {
  const [open, setOpen] = useState(defaultOpen);
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<number | null>(null);
  const context = useCloudAgentContext(cloudAgentId, open);

  useEffect(() => () => {
    if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
  }, []);

  const markdown = context.data?.markdown ?? null;

  const handleCopy = () => {
    if (!markdown) return;
    copyToClipboard(markdown);
    setCopied(true);
    if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
    resetTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      resetTimerRef.current = null;
    }, 2000);
  };

  return (
    <section
      className={styles['run-context']}
      aria-labelledby={`cloud-run-context-${itemId}`}
    >
      <div className={styles['run-context-heading']}>
        <div>
          <h3 id={`cloud-run-context-${itemId}`}>Context</h3>
          <p>What was asked, what the agent replied, and where the work stands. Paste it into another chat.</p>
        </div>
        <div className={styles['run-context-actions']}>
          {open ? (
            <button
              type="button"
              className={styles['run-context-btn']}
              data-copied={copied ? 'true' : undefined}
              disabled={!markdown}
              onClick={handleCopy}
              {...{ 'data-testid': `my-work-copy-cloud-context-${itemId}` }}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          ) : null}
          <button
            type="button"
            className={styles['run-context-btn']}
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            {...{ 'data-testid': `my-work-toggle-cloud-context-${itemId}` }}
          >
            {open ? 'Hide' : 'View context'}
          </button>
        </div>
      </div>
      {open ? (
        context.isLoading ? (
          <p className={styles['run-history-message']}>Reading the agent&rsquo;s chat…</p>
        ) : context.error ? (
          <p className={styles['run-history-message']} role="alert">
            Context is unavailable.
          </p>
        ) : markdown ? (
          <pre
            className={styles['run-context-text']}
            {...{ 'data-testid': `my-work-cloud-context-text-${itemId}` }}
          >
            {markdown}
          </pre>
        ) : null
      ) : null}
    </section>
  );
};

export default CloudAgentContextSection;
