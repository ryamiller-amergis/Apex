import React, { useEffect, useRef, useState } from 'react';
import type { ProductProposalContent } from '../../../shared/types/productRequestProposal';
import { validateProposal } from '../../../shared/utils/productRequestProposal';
import type { ProductAssessment } from '../../../shared/types/productRequestEvaluation';
import {
  useApplySuggestion,
  useDiscardSuggestion,
  useSaveProposalDraft,
  type AdminRequestView,
} from '../../hooks/useProductRequestAdmin';
import { ProposalAssistant } from './ProposalAssistant';
import { DecisionStudio, type Scenario } from './DecisionStudio';
import { ProposalEditPanel } from './ProposalEditPanel';
import { ProposalView, changedSections, sections, type ProposalSection } from './ProposalView';
import styles from './RequestAProduct.module.css';
import sheet from './ProposalWorkspace.module.css';

type Draft = NonNullable<AdminRequestView['draft']>;
interface ProposalWorkspaceProps {
  data: AdminRequestView;
  draft: Draft;
  preview: React.ReactNode;
  decisions: (scenario: Scenario | undefined, locked: boolean) => React.ReactNode;
  preparing: boolean;
  onSources: () => void;
  onTurnFinished: () => void;
  aiBlocked: boolean;
  run: (action: () => Promise<unknown>, success?: string) => Promise<boolean>;
}

const EngineeringNotes: React.FC<{
  assessment: ProductAssessment;
  run: AdminRequestView['evaluationRuns'][number];
}> = ({ assessment, run }) => {
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState(0);
  const { architecture = [], coverage = [], requirements: items } = assessment;
  const edge = architecture[selected] ?? architecture[0];
  const scores = run.fileContext.flatMap((file) => (file.status === 'included' ? (file.scores ?? []) : []));
  const match = (item: string) => item.toLowerCase().includes(filter.trim().toLowerCase());
  const matches = items.filter(match);
  const rows = coverage.filter((row) => Object.values(row).some(match));
  return (
    <>
      {edge && (
        <details className={styles.reviewTools}>
          <summary>Proposed architecture · Admin only</summary>
          <p className={styles.hint}>Assessment {run.attemptNumber} · Check against any later draft edits.</p>
          <div className={sheet.map}>
            {architecture.map(({ from, flow, to }, i) => (
              <button
                type="button"
                key={i}
                aria-pressed={i === selected}
                onClick={() => setSelected(i)}
                data-testid={`proposal-architecture-edge-${i}`}
              >
                <strong>{from}</strong>
                <span>{flow} →</span>
                <strong>{to}</strong>
              </button>
            ))}
          </div>
          <div className={sheet.explanation}>
            <strong>
              {edge.from} → {edge.to}
            </strong>{' '}
            · {edge.flow}
            <p>{assessment.technicalApproach}</p>
          </div>
        </details>
      )}
      <details className={styles.reviewTools}>
        <summary>Requirements and coverage · Admin only ({items.length})</summary>
        <p className={styles.hint}>
          Assessment {run.attemptNumber} · Proposed coverage reflects the evaluation, not later edits.
        </p>
        {scores.map(({ sheet: source, label, earned, possible, percent, rows: count }, i) => (
          <div key={i} className={sheet.score}>
            <strong>
              {source} · {label}
            </strong>{' '}
            {earned}/{possible} ({percent}%) · {count} visible rows
            <progress max={100} value={percent} aria-label={`${source} ${label}`} />
          </div>
        ))}
        {(items.length > 4 || coverage.length > 0) && (
          <div className={styles.field}>
            <input
              type="search"
              aria-label="Find a requirement"
              placeholder="Find a requirement"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              data-testid="proposal-requirements-search"
            />
          </div>
        )}
        {!!rows.length && (
          <div className={sheet.matrix}>
            <table>
              <caption>Selected requirements and proposed delivery</caption>
              <thead>
                <tr>
                  {['Requirement', 'Priority', 'Solution', 'Gap', 'Phase'].map((k) => (
                    <th key={k} scope="col">
                      {k}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr key={i}>
                    <th scope="row">{row.requirement}</th>
                    <td>{row.priority}</td>
                    <td>{row.solution}</td>
                    <td>{row.gap}</td>
                    <td>{row.phase}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!matches.length && !rows.length ? (
          <p>No matching requirements.</p>
        ) : (
          !!matches.length && (
            <details open={!rows.length}>
              <summary>Requirements ({matches.length})</summary>
              <ul className={styles.bulletList}>
                {matches.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </details>
          )
        )}
      </details>
    </>
  );
};

type ReviewFrameProps = Pick<ProposalWorkspaceProps, 'data' | 'onSources' | 'onTurnFinished' | 'aiBlocked' | 'decisions' | 'preparing'> & {
  children: React.ReactNode;
  notices?: React.ReactNode;
  actions: React.ReactNode;
  footer?: React.ReactNode;
  disabled: boolean;
  feedback?: string | null;
  preview?: boolean;
};

/** Both preliminary assessments and saved drafts open the same private review surface. */
export function ReviewFrame({
  data,
  onSources,
  onTurnFinished,
  aiBlocked,
  actions,
  decisions,
  preparing,
  notices,
  footer,
  children,
  disabled,
  feedback,
  preview = false,
}: ReviewFrameProps) {
  const [hidden, setHidden] = useState(() => window.innerWidth <= 850);
  const { draft } = data;
  const [completedTurns, setCompletedTurns] = useState(0);
  const [scenario, setScenario] = useState<Scenario>();
  const [chatBusy, setChatBusy] = useState(false);
  const binding = `${data.id}:${data.evaluationRuns[0]?.id}:${data.fileTextApproved}:${draft?.revision ?? 0}`;
  return (
    <div
      id="draft-heading"
      tabIndex={-1}
      data-testid={draft ? 'review-draft' : 'review-assessment'}
      className={sheet.workspace}
    >
      {!preview && decisions(aiBlocked ? null : scenario, disabled || chatBusy || preparing)}
      {!preview && (
        <div className={sheet.toolbar}>
          <span className={styles.statusBadge} data-testid="draft-source">
            {draft
              ? `Revision ${draft.revision}, ${draft.fromAi ? 'from AI' : 'edited by an admin'}`
              : 'Preliminary assessment · Admin only'}
          </span>
          <div className={sheet.tools}>
            {!aiBlocked && (
              <button
                type="button"
                aria-expanded={!hidden}
                className={sheet.link}
                onClick={() => setHidden(!hidden)}
                data-testid="proposal-toggle-assistant-btn"
              >
                {hidden ? 'Ask Apex' : 'Hide assistant'}
              </button>
            )}
            {actions}
          </div>
        </div>
      )}
      {!preview && notices}
      <div className={!aiBlocked && !hidden && !preview ? sheet.split : sheet.single}>
        {!aiBlocked && (
          <ProposalAssistant
            key={`${data.id}:${data.evaluationRuns[0]?.id}:${data.fileTextApproved}`}
            data={data}
            revision={draft?.revision ?? 0}
            disabled={disabled || preparing}
            onBusy={setChatBusy}
            hidden={hidden}
            preview={preview}
            feedback={feedback}
            onSources={onSources}
            onTurnFinished={() => {
              setCompletedTurns((count) => count + 1);
              onTurnFinished();
            }}
            onClose={() => setHidden(true)}
          />
        )}
        <div style={{ minWidth: 0 }}>
          {!preview && !aiBlocked && !disabled ? (
            <DecisionStudio key={binding} data={data} completedTurns={completedTurns} onSources={onSources} onScenario={setScenario}>
              {children}
            </DecisionStudio>
          ) : children}
          {!preview && footer}
        </div>
      </div>
    </div>
  );
}

export const ProposalWorkspace: React.FC<ProposalWorkspaceProps> = ({
  data,
  draft,
  preview,
  decisions,
  preparing,
  onSources,
  onTurnFinished,
  aiBlocked,
  run,
}) => {
  const [editing, setEditing] = useState<{
    base: Draft;
    section?: ProposalSection;
  } | null>(null);
  const [originalId, setOriginalId] = useState<string | null>(null);
  const [replacement, setReplacement] = useState<{
    base: Draft;
    proposal: ProductProposalContent;
    runId: string;
  } | null>(null);
  const [undo, setUndo] = useState<{
    revision: number;
    content: ProductProposalContent;
  } | null>(null);
  const lastDraft = useRef<Draft | null>(null);
  const save = useSaveProposalDraft(data.id);
  const apply = useApplySuggestion(data.id);
  const discard = useDiscardSuggestion(data.id);
  const ready = !aiBlocked ? data.suggestions.find((s) => s.status === 'ready' && s.content) : undefined;
  const stale = ready && ready.baseRevision !== draft.revision;
  const proposed = !stale && ready?.content;
  const changes = proposed ? changedSections(draft.content, proposed) : [];
  const history = data.revisions ?? [];
  const last = history[0]?.revision === draft.revision - 1 ? history[0] : undefined;
  const updated = last?.previous ? changedSections(last.previous, draft.content) : [];
  const restore = (restoreRevision: number) => run(
    () => save.mutateAsync({ baseRevision: draft.revision, restoreRevision }),
    `Restored revision ${restoreRevision} as a new draft.`,
  );
  const showOriginal = ready?.id === originalId;
  const busy =
    save.isPending ||
    apply.isPending ||
    discard.isPending ||
    data.suggestions.some((s) => s.status === 'pending');
  const locked = busy || !!editing || !!ready || !!replacement;
  const check = validateProposal(draft.content, 'send');
  const feedback =
    data.status === 'changes_requested'
      ? data.decisions.find(
          (d) => d.proposalVersionId === data.activeProposalVersionId && d.decision === 'changes_requested',
        )?.comment
      : null;
  const latest = data.evaluationRuns[0];
  const alternative = latest?.result?.notAppliedReason === 'manual-draft' && latest.result.proposal;
  const assessment = latest?.result?.evaluation?.assessment;
  const previous = (base: Draft) => setUndo({ revision: base.revision + 1, content: base.content });
  useEffect(() => {
    const before = lastDraft.current;
    lastDraft.current = draft;
    // The chat applies its edits directly. Keep Undo for that change, like a manual save.
    const applied = data.suggestions[0];
    if (before && before.revision + 1 === draft.revision && applied?.status === 'applied' && applied.baseRevision === before.revision) {
      setUndo({ revision: draft.revision, content: before.content });
    }
  }, [draft, data.suggestions]);
  const editor = editing && (
    <ProposalEditPanel
      draft={editing.base}
      section={editing.section}
      pending={save.isPending}
      data-testid="proposal-edit-form"
      onCancel={() => setEditing(null)}
      onSave={async (content) => {
        const ok = await run(() => save.mutateAsync({ baseRevision: editing.base.revision, content }), 'Draft saved.');
        if (ok) {
          previous(editing.base);
          setEditing(null);
        }
        return ok;
      }}
    />
  );

  return (
    <ReviewFrame
      data={data}
      aiBlocked={aiBlocked}
      preview={!!preview}
      decisions={decisions}
      preparing={preparing}
      disabled={locked}
      feedback={feedback}
      onSources={onSources}
      onTurnFinished={onTurnFinished}
      actions={
        <>
          <button
            className={styles.ghostButton}
            type="button"
            disabled={locked || preparing}
            data-testid="edit-draft"
            onClick={() => setEditing({ base: draft })}
          >
            Edit draft
          </button>
          <button
            className={styles.ghostButton}
            type="button"
            disabled={locked || preparing || (!last && undo?.revision !== draft.revision)}
            data-testid="proposal-undo-btn"
            onClick={async () => {
              if (last) {
                await restore(last.revision);
                return;
              }
              if (
                undo &&
                (await run(
                  () =>
                    save.mutateAsync({
                      baseRevision: undo.revision,
                      content: undo.content,
                    }),
                  'Last edit undone.',
                ))
              )
                setUndo(null);
            }}
          >
            Undo
          </button>
          {!!history.length && (
            <details className={sheet.historyMenu}>
              <summary>Revision history</summary>
              <div className={sheet.historyList}>
                {history.map(row => (
                  <p key={row.revision}>
                    Revision {row.revision} · {new Date(row.updatedAt).toLocaleString()}{' '}
                    <button
                      type="button"
                      className={sheet.link}
                      disabled={locked || preparing}
                      data-testid={`proposal-restore-revision-${row.revision}`}
                      onClick={() => void restore(row.revision)}
                    >
                      Restore revision {row.revision}
                    </button>
                  </p>
                ))}
              </div>
            </details>
          )}
        </>
      }
      notices={
        <>
          {!!updated.length && !editing && (
            <p role="status" className={styles.hint}>
              Updated in revision {draft.revision}: {updated.map(key => sections[key].title).join(', ')}
            </p>
          )}
          {!editing && !replacement && !proposed && !check.ok && (
            <div className={styles.notice} data-testid="send-blockers">
              <strong>Before sending:</strong>
              <ul className={styles.bulletList}>
                {check.errors.map((e) => <li key={e}>{e}</li>)}
              </ul>
            </div>
          )}
          {feedback && (
            <div className={styles.notice}>
              <strong>Requester feedback</strong>
              <p>{feedback}</p>
            </div>
          )}
          {assessment?.citationReview && (
            <button
              type="button"
              className={sheet.link}
              onClick={onSources}
              data-testid="proposal-citation-review-btn"
            >
              Check unmatched references before sharing
            </button>
          )}
          {alternative &&
            !editing &&
            !ready &&
            !replacement &&
            data.status === 'submitted' &&
            changedSections(draft.content, alternative).length > 0 && (
              <div className={styles.notice}>
                Apex kept your edits after the last evaluation.{' '}
                <button
                  type="button"
                  className={sheet.link}
                  disabled={busy}
                  data-testid="proposal-review-new-btn"
                  onClick={() => setReplacement({ base: draft, proposal: alternative, runId: latest.id })}
                >
                  Review new proposal
                </button>
              </div>
            )}
        </>
      }
    >
      {preview || (
        <div className={sheet.paper}>
          {replacement && (
            <div className={styles.notice}>
              <strong>New proposal from the evaluation</strong>
              <p>Using this proposal replaces your working draft. Sent versions stay unchanged.</p>
              <div className={styles.actions}>
                <button
                  type="button"
                  className={styles.ghostButton}
                  disabled={save.isPending}
                  data-testid="proposal-keep-draft-btn"
                  onClick={() => setReplacement(null)}
                >
                  Keep my draft
                </button>
                <button
                  type="button"
                  className={styles.primaryButton}
                  disabled={busy || draft.revision !== replacement.base.revision || latest?.id !== replacement.runId}
                  data-testid="proposal-use-replacement-btn"
                  onClick={async () => {
                    if (
                      await run(
                        () =>
                          save.mutateAsync({ baseRevision: replacement.base.revision, content: replacement.proposal }),
                        'Draft saved.',
                      )
                    ) {
                      previous(replacement.base);
                      setReplacement(null);
                    }
                  }}
                >
                  Use this proposal
                </button>
              </div>
            </div>
          )}
          {ready && !editing && !replacement && (
            <div className={styles.notice}>
              <strong>
                {stale
                  ? 'Draft changed. Discard this suggestion and try again.'
                  : changes.length
                    ? `Suggested edits · ${changes.map((k) => sections[k].title).join(', ')}`
                    : 'No changes suggested'}
              </strong>
              <p>{ready.instruction}</p>
              <div className={styles.actions}>
                {!stale && !!changes.length && (
                  <button
                    type="button"
                    className={sheet.link}
                    data-testid="proposal-toggle-original-btn"
                    onClick={() => setOriginalId(showOriginal ? null : ready.id)}
                  >
                    {showOriginal ? 'Show changes' : 'Show original'}
                  </button>
                )}
                <button
                  type="button"
                  className={styles.ghostButton}
                  disabled={busy}
                  data-testid="discard-suggestion"
                  onClick={() => void run(() => discard.mutateAsync(ready.id))}
                >
                  Discard
                </button>
                <button
                  type="button"
                  className={styles.primaryButton}
                  data-testid="apply-suggestion"
                  disabled={busy || stale || !changes.length || showOriginal}
                  onClick={async () => {
                    if (await run(() => apply.mutateAsync(ready.id), 'The AI edit was applied to the draft.'))
                      previous(draft);
                  }}
                >
                  Apply change
                </button>
              </div>
            </div>
          )}
          {replacement ? (
            <ProposalView
              proposal={replacement.proposal}
              changed={changedSections(replacement.base.content, replacement.proposal)}
              data-testid="replacement-preview"
            />
          ) : editing && !editing.section ? (
            editor
          ) : !editing && proposed && !showOriginal ? (
            <div data-testid="suggestion-preview">
              <ProposalView proposal={proposed} changed={changes} data-testid="suggestion-view" />
            </div>
          ) : (
            <ProposalView
              proposal={editing?.base.content ?? draft.content}
              changed={updated}
              data-testid="draft-view"
              editor={editing?.section ? { section: editing.section, form: editor } : undefined}
              onEdit={locked || preparing ? undefined : (section) => setEditing({ base: draft, section })}
              requirements={assessment && <EngineeringNotes key={latest.id} run={latest} assessment={assessment} />}
            />
          )}
        </div>
      )}
    </ReviewFrame>
  );
};
