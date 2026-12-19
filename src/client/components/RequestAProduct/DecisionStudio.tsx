import React, { useEffect, useRef, useState } from 'react';
import type { DecisionPreview } from '../../../shared/types/intakeDecisionPreview';
import { savedDecision } from '../../../shared/utils/intakeDecision';
import type { AdminRequestView } from '../../hooks/useProductRequestAdmin';
import { postJson } from '../../hooks/useProductRequests';
import { decisionOpenUi, ownershipCost } from './decisionOpenUi';
import { DeliveryPlanning } from './DeliveryPlanning';
import styles from './DecisionStudio.module.css';

const assets = '/api/product-requests/admin/canvas-assets';
// The iframe isolates OpenUI's global styles and React runtime. No request data goes into HTML.
const shell = `<!doctype html><html lang="en"><head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'">
<link rel="stylesheet" href="${assets}/openui-styles.css">
<style>
html,body{margin:0;height:auto;min-height:0;overflow:hidden}
body{font:16px/1.5 system-ui;color:#182332}
main{display:flow-root;overflow-x:auto;overflow-wrap:anywhere}
a{pointer-events:none}
</style>
<script src="${assets}/openui-bundle.min.js"></script></head><body><main></main></body></html>`;

interface OpenUiRuntime {
  React: typeof React;
  createRoot: (element: HTMLElement) => {
    render: (view: React.ReactElement) => void;
    unmount: () => void;
  };
  Renderer: React.ComponentType<{ response: string; library: unknown }>;
  openuiChatLibrary: unknown;
}

// Let the review page own vertical scrolling. An inner scrollbar changes the
// width of the charts and can cause the measured height to alternate forever.
export function observeCanvasHeight(iframe: HTMLIFrameElement, main: HTMLElement) {
  let pending = 0;
  let applied = 0;
  const observer = new ResizeObserver(([entry]) => {
    cancelAnimationFrame(pending);
    const height = Math.ceil(entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height);
    // Ignore transient empty renders and rounding changes within the bottom padding.
    if (!height || Math.abs(height - applied) <= 2) return;
    pending = requestAnimationFrame(() => {
      applied = height;
      iframe.style.height = `${height + 8}px`;
    });
  });
  observer.observe(main, { box: 'border-box' });
  return () => {
    observer.disconnect();
    cancelAnimationFrame(pending);
  };
}

function OpenUiDocument({
  response,
  onFailure,
}: {
  response: string;
  onFailure: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const render = useRef<((text: string) => void) | null>(null);
  const [ready, setReady] = useState<{
    runtime: OpenUiRuntime;
    main: HTMLElement;
  }>();
  useEffect(() => {
    const iframe = frame.current;
    if (!iframe || !ready) return;
    const { runtime, main } = ready;
    const root = runtime.createRoot(main);
    const stopSizing = observeCanvasHeight(iframe, main);
    render.current = (text) =>
      root.render(
        runtime.React.createElement(runtime.Renderer, {
          library: runtime.openuiChatLibrary,
          response: text,
        })
      );
    const timer = window.setTimeout(() => {
      if (!main.textContent?.trim()) onFailure();
    }, 6000);
    return () => {
      render.current = null;
      window.clearTimeout(timer);
      stopSizing();
      queueMicrotask(() => root.unmount());
    };
  }, [ready, onFailure]);
  useEffect(() => {
    if (ready) render.current?.(response);
  }, [ready, response]);
  return (
    <iframe
      ref={frame}
      title="Interactive decision brief"
      className={styles.frame}
      srcDoc={shell}
      onLoad={({ currentTarget }) => {
        const win = currentTarget.contentWindow as
          | (Window & { __OpenUI?: OpenUiRuntime })
          | null;
        if (win?.location.href === 'about:blank') return;
        const main = win?.document.querySelector('main');
        if (win?.__OpenUI && main) setReady({ runtime: win.__OpenUI, main });
        else onFailure();
      }}
    />
  );
}

type CanvasResult = DecisionPreview & {
  id: string;
  assumptions: string;
  publicQuery: string;
};

/** `blocked` means the canvas cannot become a requester proposal until the open decision is resolved. */
export type Scenario = { id: string; blocked: boolean } | null;
const UNSENDABLE_PATHS = ['Defer', 'Review', 'Decline'];

export function DecisionStudio({
  data,
  completedTurns,
  onSources,
  onScenario,
  children,
}: {
  data: AdminRequestView;
  completedTurns: number;
  onSources: () => void;
  onScenario: (scenario: Scenario | undefined) => void;
  children: React.ReactNode;
}) {
  const [comparison, setScenario] = useState<CanvasResult | null>();
  const [showSaved, setShowSaved] = useState(false);
  const scenario = showSaved ? null : comparison;
  const [pending, setPending] = useState(true);
  const [error, setError] = useState('');
  const [years, setYears] = useState<1 | 3>(1);
  const [query, setQuery] = useState('');
  const [assumptions, setAssumptions] = useState('');
  const [failed, setFailed] = useState(false);
  const rendererFailed = React.useCallback(() => setFailed(true), []);
  const { id } = data;
  const evaluationId = data.evaluationRuns[0]?.id ?? null;
  const revision = data.draft?.revision ?? 0;
  const lastTurn = useRef(completedTurns);
  const request = useRef<symbol | null>(null);
  const latest = data.evaluationRuns[0];
  const draft = latest?.status === 'clarification_needed' && data.draft?.fromAi ? null : data.draft?.content;
  const saved = React.useMemo(() => savedDecision({
    draft,
    evaluation: latest?.result?.evaluation,
    files: latest?.fileContext ?? [],
    fileTextApproved: !!data.fileTextApproved,
  }), [draft, latest, data.fileTextApproved]);
  const current = scenario ?? saved;
  const doc = current?.document;
  const winner = doc?.options[0];
  const delivery = winner && !['Review', 'Decline', 'Defer'].includes(winner.path);
  const cost = winner && ownershipCost(winner, years);
  const approved = data.fileTextApproved && data.attachments.length > 0;
  const costText = cost
    ? `${cost.currency} ${cost.min.toLocaleString()}${cost.max !== cost.min ? `–${cost.max.toLocaleString()}` : ''}`
    : 'Not priced';
  const load = React.useCallback(
    async (
      mode: 'open' | 'turn' | 'research',
      terms?: { publicQuery: string; assumptions: string }
    ) => {
      const sequence = Symbol();
      request.current = sequence;
      setPending(true);
      setError('');
      try {
        const result = await postJson<CanvasResult | null>(
          `/api/product-requests/admin/${id}/canvas`,
          {
            revision,
            evaluationId,
            cachedOnly: mode !== 'research',
            update: mode === 'research',
            ...terms,
          }
        );
        if (sequence !== request.current) return;
        setScenario(result?.document ? result : null);
        if (mode !== 'open') setShowSaved(false);
        if (mode !== 'turn') {
          setQuery(result?.publicQuery ?? '');
          setAssumptions(result?.assumptions ?? '');
        }
      } catch (err) {
        if (sequence === request.current)
          setError(
            err instanceof Error ? err.message : 'Could not load the canvas.'
          );
      } finally {
        if (sequence === request.current) setPending(false);
      }
    },
    [id, revision, evaluationId]
  );

  useEffect(() => {
    if (pending || (failed && scenario)) onScenario(undefined);
    else onScenario(scenario ? { id: scenario.id, blocked: UNSENDABLE_PATHS.includes(scenario.document.options[0]?.path ?? '') } : null);
    return () => onScenario(undefined);
  }, [scenario, pending, failed, onScenario]);

  useEffect(() => {
    void load('open');
    return () => {
      request.current = null;
    };
  }, [load]);

  useEffect(() => {
    if (lastTurn.current === completedTurns || pending) return;
    lastTurn.current = completedTurns;
    void load('turn');
  }, [completedTurns, pending, load]);

  return (
    <section
      className={styles.studio}
      aria-label="Solution consultant"
      data-testid="decision-studio"
    >
      <div className={styles.controls}>
        <div className={styles.bar}>
          <div>
            <span className={styles.label}>Private decision canvas</span>
            <h2>{data.title}</h2>
          </div>
          <button
            type="button"
            className={styles.link}
            onClick={onSources}
            data-testid="decision-studio-sources-btn"
          >
            {approved
              ? 'Intake + approved files'
              : 'Intake only · Review sources'}{' '}
            ↗
          </button>
        </div>
        <div className={styles.bar}>
          <span className={styles.meta}>
            {scenario && (revision ? 'Private comparison · ' : 'Updated proposal · ')}
            Ask Apex to refine this recommendation. Review the requester copy before sending.
            {scenario && ' Saved privately for this review.'}
          </span>
          {comparison && draft && (
            <button
              className={styles.link}
              type="button"
              disabled={pending}
              onClick={() => setShowSaved(!showSaved)}
              data-testid="decision-studio-toggle-saved-btn"
            >
              {showSaved ? 'View private comparison' : 'Return to saved draft'}
            </button>
          )}
        </div>
        <details className={styles.research}>
          <summary>Comparison assumptions and public research</summary>
          <p>
            Only the search terms go to public search engines. The AI sees
            comparison assumptions. Enter internal rates under Hosting and operations.
          </p>
          <div className={styles.actions}>
            <input
              disabled={pending}
              maxLength={600}
              aria-label="Planning assumptions"
              value={assumptions}
              onChange={(e) => setAssumptions(e.target.value)}
              placeholder="Example: 50 users, 10,000 documents per year"
              data-testid="decision-studio-assumptions-input"
            />
            <input
              disabled={pending}
              maxLength={200}
              aria-label="Public search terms"
              placeholder="Product, licensing or capability to check"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              data-testid="decision-studio-search-input"
            />
            <button
              className={styles.primary}
              type="button"
              disabled={pending}
              data-testid="decision-studio-research-btn"
              onClick={() =>
                void load('research', {
                  publicQuery: query.trim(),
                  assumptions: assumptions.trim(),
                })
              }
            >
              {query.trim() ? 'Search and compare' : 'Apply assumptions'}
            </button>
          </div>
        </details>
        {(error || failed) && (
          <p className={styles.error} role="alert">
            {failed
              ? 'The interactive view could not load. The saved review is available below.'
              : error}{' '}
            <button
              type="button"
              data-testid="decision-studio-retry-btn"
              onClick={() => {
                setFailed(false);
                void load('open');
              }}
            >
              Retry
            </button>
          </p>
        )}
        {pending && (
          <p role="status">
            {scenario === undefined ? 'Opening your decision canvas…' : 'Updating your decision canvas…'}
          </p>
        )}
      </div>
      {pending && scenario === undefined ? null : doc && current && winner && !failed ? (
        <>
          <article className={styles.paper}>
            <div className={styles.bar}>
              <span className={styles.label}>
                {winner.path === 'Review' ? 'Needs clarification' : `Recommended · ${winner.path}`}
              </span>
              {delivery && <div
                role="group"
                className={styles.period}
                aria-label="Ownership period"
              >
                {([1, 3] as const).map((period) => (
                  <button
                    type="button"
                    key={period}
                    aria-pressed={years === period}
                    onClick={() => setYears(period)}
                    data-testid={`decision-studio-period-${period}`}
                  >
                    {period === 1 ? 'First year' : '3 years'}
                  </button>
                ))}
              </div>}
            </div>
            <h2 aria-live="polite">{doc.recommendation}</h2>
            <p>{doc.reason}</p>
            {delivery && <dl className={styles.metrics}>
              <div>
                <dt>{years}-year cost</dt>
                <dd>{costText}</dd>
              </div>
              <div>
                <dt>{!scenario && draft?.delivery ? 'Through launch' : 'First value'}</dt>
                <dd>{winner.time}</dd>
              </div>
              <div>
                <dt>Options</dt>
                <dd>{doc.options.length}</dd>
              </div>
              <div>
                <dt>Findings</dt>
                <dd>{current.sources.length}</dd>
              </div>
            </dl>}
            {!scenario && draft?.recommendation === 'build' && !draft.delivery && (
              <p className={styles.warning}>
                This draft has no effort breakdown. Select <strong>Build delivery plan</strong> in Ask Apex to add one using the current draft and approved sources.
              </p>
            )}
            {!scenario && draft?.delivery && data.draft && (
              <DeliveryPlanning key={revision} data={data} draft={data.draft} plan={draft.delivery} />
            )}
            <OpenUiDocument
              response={decisionOpenUi(doc, years, scenario ? null : draft)}
              onFailure={rendererFailed}
            />
            {current.warnings.map((warning) => (
              <p key={warning} className={styles.warning} role="status">
                {warning}
              </p>
            ))}
            <h3>Evidence and assumptions</h3>
            <p>
              {current.files.length
                ? `Included: ${current.files.join(', ')}`
                : 'No file text used.'}{' '}
              Estimates are for planning, not quotes.
            </p>
            {current.sources.map((source, i) => (
              <details key={`${source.id}-${i}`} className={styles.source}>
                <summary>{doc.citations[i].finding}</summary>
                {source.url ? (
                  <a
                    href={source.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid={`decision-studio-source-link-${i}`}
                  >
                    {source.label} ↗
                  </a>
                ) : (
                  <b>{source.label}</b>
                )}
                <blockquote>{source.excerpt}</blockquote>
              </details>
            ))}
          </article>
          <details className={styles.research}>
            <summary>
              {revision
                ? `Saved proposal · revision ${revision}`
                : 'Assessment details'}
            </summary>
            {children}
          </details>
        </>
      ) : (
        children
      )}
    </section>
  );
}
