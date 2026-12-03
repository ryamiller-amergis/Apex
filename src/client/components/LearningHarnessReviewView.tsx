import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileText,
  Flag,
  Search,
  Server,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type {
  HarnessCitation,
  HarnessCorrectionAction,
  HarnessFieldCorrectionInput,
  HarnessReasonCode,
  HarnessReviewField,
  HarnessReviewRecord,
  HarnessReviewView,
} from '../../shared/types/learningHarness';
import { HARNESS_REASON_CODES } from '../../shared/types/learningHarness';
import {
  harnessSourceFileUrl,
  useCreateTrainingExample,
  useHarnessKnowledgeFile,
  useHarnessSourcePages,
  useSubmitHarnessReview,
} from '../hooks/useLearningHarness';
import styles from './LearningHarnessPage.module.css';

interface Props {
  project: string;
  review: HarnessReviewRecord;
  canSubmit: boolean;
  onBack: () => void;
}

interface FlattenedFieldItem {
  viewId: string;
  sectionLabel: string;
  field: HarnessReviewField;
}

interface FieldDraft {
  action: HarnessCorrectionAction;
  value: string;
  reasonCode?: HarnessReasonCode;
  note: string;
}

function formatCitationLabel(citation: HarnessCitation): string {
  if (citation.sourceType === 'repo-file') {
    return citation.repoPath || citation.sectionRef || 'Repo file';
  }
  if (citation.sourceType === 'mcp-reference') {
    return `${citation.mcpServerName || 'MCP'}${citation.recordLabel ? ` · ${citation.recordLabel}` : ''}`;
  }
  const base = citation.fileName || 'Source file';
  return citation.pageNum ? `${base} · p.${citation.pageNum}` : base;
}

function collectAllFields(views: HarnessReviewView[]): FlattenedFieldItem[] {
  const out: FlattenedFieldItem[] = [];
  for (const view of views) {
    if (view.kind === 'sheet') {
      for (const row of view.rows) {
        out.push({ viewId: view.viewId, sectionLabel: row.category, field: row.field });
      }
    } else if (view.kind === 'document') {
      for (const sec of view.sections) {
        for (const f of sec.fields) {
          out.push({ viewId: view.viewId, sectionLabel: sec.heading, field: f });
        }
      }
    } else if (view.kind === 'qa') {
      for (const item of view.items) {
        out.push({
          viewId: view.viewId,
          sectionLabel: item.category,
          field: {
            fieldKey: item.qaId,
            label: item.question,
            origin: item.origin,
            value: item.answer,
            inputType: 'textarea',
            confidence: item.confidence,
            citation: item.citation,
            skillPath: item.skillPath,
          },
        });
      }
    }
  }
  return out;
}

function renderHighlightedText(text: string, quote?: string | null) {
  if (!quote || quote.trim().length < 6) return text;
  const needle = quote.trim().slice(0, 120);
  const idx = text.toLowerCase().indexOf(needle.toLowerCase());
  if (idx === -1) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className={styles.highlightMark}>{text.slice(idx, idx + needle.length)}</mark>
      {text.slice(idx + needle.length)}
    </>
  );
}

export const LearningHarnessReviewView: React.FC<Props> = ({
  project,
  review,
  canSubmit,
  onBack,
}) => {
  const pkg = review.reviewPackage;
  const views = pkg.views;
  const allFields = useMemo(() => collectAllFields(views), [views]);

  const [activeViewId, setActiveViewId] = useState<string>(views[0]?.viewId ?? 'summary');
  const [drafts, setDrafts] = useState<Record<string, FieldDraft>>({});
  const [selectedFieldKey, setSelectedFieldKey] = useState<string | null>(
    allFields[0]?.field.fieldKey ?? null,
  );

  const initialCitation = useMemo<HarnessCitation | null>(() => {
    const fromField = allFields.find((item) => item.field.citation)?.field.citation;
    if (fromField) return fromField;
    for (const v of views) {
      if (v.kind === 'findings') {
        const hit = v.items.find((i) => i.citation)?.citation;
        if (hit) return hit;
      }
    }
    return null;
  }, [allFields, views]);

  const [activeCitation, setActiveCitation] = useState<HarnessCitation | null>(initialCitation);
  const [selectedFile, setSelectedFile] = useState<string | undefined>(
    initialCitation?.sourceType === 'uploaded-document' ? initialCitation.fileName : undefined,
  );
  const [pageNumber, setPageNumber] = useState<number>(initialCitation?.pageNum ?? 1);
  const [searchInput, setSearchInput] = useState('');
  const [submittedSearch, setSubmittedSearch] = useState('');
  const [reviewerComment, setReviewerComment] = useState('');
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const submitMutation = useSubmitHarnessReview(project);
  const saveExampleMutation = useCreateTrainingExample(project);

  // Initialize field drafts from package + any previously saved corrections
  useEffect(() => {
    const existingByKey = new Map(review.corrections.map((c) => [c.fieldKey, c]));
    const next: Record<string, FieldDraft> = {};
    for (const { field } of allFields) {
      const saved = existingByKey.get(field.fieldKey);
      if (saved) {
        next[field.fieldKey] = {
          action: saved.action,
          value: saved.humanValue === null || saved.humanValue === undefined ? '' : String(saved.humanValue),
          reasonCode: (saved.reasonCode as HarnessReasonCode) || undefined,
          note: saved.reasonNote ?? '',
        };
      } else {
        const initialVal =
          field.origin === 'missing_from_source' || field.value === null || field.value === undefined
            ? ''
            : String(field.value);
        next[field.fieldKey] = {
          action: field.origin === 'missing_from_source' ? 'filled' : 'confirmed',
          value: initialVal,
          note: '',
        };
      }
    }
    setDrafts(next);
  }, [allFields, review.corrections]);

  const sourcePagesQuery = useHarnessSourcePages(project, review.playbookRunId, {
    file: selectedFile,
    page: pageNumber,
    search: submittedSearch || undefined,
  });

  const repoFilePath =
    activeCitation?.sourceType === 'repo-file' ? activeCitation.repoPath ?? null : null;
  const repoFileQuery = useHarnessKnowledgeFile(project, repoFilePath);

  const jumpToCitation = (citation: HarnessCitation, fieldKey?: string) => {
    if (fieldKey) setSelectedFieldKey(fieldKey);
    setActiveCitation(citation);
    if (citation.sourceType === 'uploaded-document') {
      if (citation.fileName) setSelectedFile(citation.fileName);
      if (citation.pageNum) setPageNumber(citation.pageNum);
      setSubmittedSearch('');
    }
  };

  const updateDraft = (field: HarnessReviewField, patch: Partial<FieldDraft>) => {
    setDrafts((prev) => {
      const current = prev[field.fieldKey] ?? {
        action: field.origin === 'missing_from_source' ? 'filled' : 'confirmed',
        value: field.origin === 'missing_from_source' || field.value == null ? '' : String(field.value),
        note: '',
      };
      const merged = { ...current, ...patch };
      if (
        patch.value !== undefined &&
        field.origin === 'found' &&
        merged.action !== 'flagged_wrong'
      ) {
        const aiStr = field.value == null ? '' : String(field.value);
        merged.action = patch.value.trim() !== aiStr.trim() ? 'edited' : 'confirmed';
      }
      return { ...prev, [field.fieldKey]: merged };
    });
  };

  const confirmAllHighConfidence = (items: FlattenedFieldItem[]) => {
    setDrafts((prev) => {
      const next = { ...prev };
      for (const { field } of items) {
        if (field.origin === 'found' && field.confidence === 'high') {
          next[field.fieldKey] = {
            ...(next[field.fieldKey] ?? { value: String(field.value ?? ''), note: '' }),
            action: 'confirmed',
            value: field.value == null ? '' : String(field.value),
          };
        }
      }
      return next;
    });
    setBannerMsg('Confirmed all high-confidence AI findings.');
  };

  const handleDecision = async (decision: 'approved' | 'rejected') => {
    setErrorMsg(null);
    setBannerMsg(null);
    const corrections: HarnessFieldCorrectionInput[] = allFields.map(({ viewId, field }) => {
      const draft = drafts[field.fieldKey] ?? {
        action: field.origin === 'missing_from_source' ? 'filled' : 'confirmed',
        value: field.origin === 'missing_from_source' || field.value == null ? '' : String(field.value),
        note: '',
      };
      return {
        viewId,
        fieldKey: field.fieldKey,
        label: field.label,
        origin: field.origin,
        aiValue: field.value,
        humanValue: draft.value.trim() || null,
        action: draft.action,
        reasonCode: draft.reasonCode ?? null,
        reasonNote: draft.note.trim() || null,
        confidence: field.confidence ?? null,
        citation: field.citation ?? null,
        skillPath: field.skillPath ?? null,
      };
    });

    try {
      const result = await submitMutation.mutateAsync({
        reviewId: review.id,
        decision,
        comment: reviewerComment.trim() || undefined,
        corrections,
      });
      setBannerMsg(
        decision === 'approved'
          ? result.gateAdvanced
            ? `Approved! Playbook resumed and Promptfoo scored ${result.evalRun.passedChecks}/${result.evalRun.totalChecks}.`
            : `Approved! Promptfoo scored ${result.evalRun.passedChecks}/${result.evalRun.totalChecks}.`
          : 'Marked rejected and recorded training signals.',
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to submit review');
    }
  };

  const handleSaveGoldenExample = async () => {
    setErrorMsg(null);
    const expectedOutput: Record<string, unknown> = {};
    for (const { field } of allFields) {
      expectedOutput[field.fieldKey] = drafts[field.fieldKey]?.value ?? field.value ?? '';
    }
    const citations = allFields
      .map((item) => item.field.citation)
      .filter((c): c is HarnessCitation => Boolean(c))
      .slice(0, 6);
    try {
      await saveExampleMutation.mutateAsync({
        workflowId: review.workflowId,
        sourceReviewId: review.id,
        mode: views.some((v) => v.kind === 'qa') ? 'qa-grounding' : 'document-validation',
        title: `${review.title} (Verified Golden Example)`,
        inputSummary: `Captured from review ${review.id.slice(0, 8)} (${pkg.sourceFiles.map((s) => s.fileName).join(', ') || 'Direct session'})`,
        expectedOutput,
        referenceCitations: citations,
      });
      setBannerMsg('Saved as a Golden Training Example for future Promptfoo benchmarks!');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save training example');
    }
  };

  const isDecided = review.status !== 'pending';
  const activeView = views.find((v) => v.viewId === activeViewId) ?? views[0] ?? null;
  const activePage = sourcePagesQuery.data?.pages[0] ?? null;

  const activeSourceFileIndex = useMemo(() => {
    const files = sourcePagesQuery.data?.files ?? [];
    if (!selectedFile) return 0;
    const found = files.find((f) => f.fileName === selectedFile);
    return found ? found.fileIndex : 0;
  }, [sourcePagesQuery.data?.files, selectedFile]);

  const renderFieldCard = (item: FlattenedFieldItem) => {
    const { field } = item;
    const draft = drafts[field.fieldKey] ?? {
      action: field.origin === 'missing_from_source' ? 'filled' : 'confirmed',
      value: field.origin === 'missing_from_source' || field.value == null ? '' : String(field.value),
      note: '',
    };
    const isSelected = selectedFieldKey === field.fieldKey;
    const needsReason =
      field.origin === 'found' && (draft.action === 'edited' || draft.action === 'flagged_wrong');

    return (
      <div
        key={field.fieldKey}
        className={`${styles.fieldCard} ${isSelected ? styles.fieldCardActive : ''}`}
        onClick={() => {
          setSelectedFieldKey(field.fieldKey);
          if (field.citation) jumpToCitation(field.citation, field.fieldKey);
        }}
        data-testid={`review-field-${field.fieldKey}`}
      >
        <div className={styles.fieldTop}>
          <div>
            <div className={styles.fieldLabel}>{field.label}</div>
            {field.description && <div className={styles.fieldDesc}>{field.description}</div>}
          </div>
          <div className={styles.pillRow}>
            {field.exportTarget?.cell && (
              <span className={styles.pill}>
                {field.exportTarget.sheet ? `${field.exportTarget.sheet}!` : ''}
                {field.exportTarget.cell}
              </span>
            )}
            {field.origin === 'missing_from_source' ? (
              <span className={`${styles.pill} ${styles.pillWarn}`}>Needs your input</span>
            ) : (
              <span
                className={`${styles.pill} ${field.confidence === 'high' ? styles.pillSuccess : ''}`}
              >
                {field.confidence ? `${field.confidence} confidence` : 'Found in source'}
              </span>
            )}
          </div>
        </div>

        {field.inputType === 'select' && field.options && field.options.length > 0 ? (
          <select
            className={styles.select}
            value={draft.value}
            disabled={isDecided || !canSubmit}
            onChange={(e) => updateDraft(field, { value: e.target.value })}
            data-testid={`review-input-${field.fieldKey}`}
          >
            <option value="">Select value...</option>
            {field.options.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        ) : field.inputType === 'textarea' ? (
          <textarea
            className={styles.textarea}
            rows={2}
            value={draft.value}
            disabled={isDecided || !canSubmit}
            placeholder={
              field.origin === 'missing_from_source'
                ? 'Not in source files — enter your team answer...'
                : 'Edit answer...'
            }
            onChange={(e) => updateDraft(field, { value: e.target.value })}
            data-testid={`review-input-${field.fieldKey}`}
          />
        ) : (
          <input
            className={styles.input}
            value={draft.value}
            disabled={isDecided || !canSubmit}
            placeholder={
              field.origin === 'missing_from_source'
                ? 'Not in source files — enter your answer...'
                : 'Edit answer...'
            }
            onChange={(e) => updateDraft(field, { value: e.target.value })}
            data-testid={`review-input-${field.fieldKey}`}
          />
        )}

        <div className={styles.cardFooter}>
          <div className={styles.pillRow}>
            {field.citation ? (
              <button
                type="button"
                className={styles.citationBtn}
                onClick={(e) => {
                  e.stopPropagation();
                  jumpToCitation(field.citation!, field.fieldKey);
                }}
                data-testid={`review-citation-${field.fieldKey}`}
              >
                {field.citation.sourceType === 'mcp-reference' ? (
                  <Server size={12} />
                ) : field.citation.sourceType === 'repo-file' ? (
                  <BookOpen size={12} />
                ) : (
                  <FileText size={12} />
                )}
                {formatCitationLabel(field.citation)}
              </button>
            ) : field.origin === 'missing_from_source' ? (
              <span className={styles.fieldGroupHint}>
                No source excerpt — requires reviewer knowledge
              </span>
            ) : null}
          </div>

          {field.origin === 'found' && !isDecided && canSubmit && (
            <div className={styles.actionGroup}>
              <button
                type="button"
                className={`${styles.actionChip} ${draft.action === 'confirmed' ? styles.actionChipActive : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  updateDraft(field, {
                    action: 'confirmed',
                    value: field.value == null ? '' : String(field.value),
                  });
                }}
                data-testid={`review-confirm-${field.fieldKey}`}
              >
                <Check size={12} /> Confirm
              </button>
              <button
                type="button"
                className={`${styles.actionChip} ${draft.action === 'flagged_wrong' ? styles.actionChipActive : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  updateDraft(field, { action: 'flagged_wrong' });
                }}
                data-testid={`review-flag-${field.fieldKey}`}
              >
                <Flag size={12} /> Flag
              </button>
            </div>
          )}
        </div>

        {needsReason && (
          <div
            className={styles.reasonRow}
            onClick={(e) => e.stopPropagation()}
            data-testid={`review-reason-row-${field.fieldKey}`}
          >
            <span className={styles.fieldGroupHint}>
              Why did this change? (feeds Skill Learning &amp; Promptfoo)
            </span>
            <div className={styles.chipRow}>
              {HARNESS_REASON_CODES.map((opt) => (
                <button
                  key={opt.code}
                  type="button"
                  className={`${styles.reasonChip} ${draft.reasonCode === opt.code ? styles.reasonChipActive : ''}`}
                  onClick={() => updateDraft(field, { reasonCode: opt.code })}
                  data-testid={`review-reason-${field.fieldKey}-${opt.code}`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <input
              className={styles.input}
              value={draft.note}
              onChange={(e) => updateDraft(field, { note: e.target.value })}
              placeholder="Optional reviewer note to train the harness..."
              data-testid={`review-note-${field.fieldKey}`}
            />
          </div>
        )}
      </div>
    );
  };

  const renderFieldGroups = (items: FlattenedFieldItem[]) => {
    const missing = items.filter((i) => i.field.origin === 'missing_from_source');
    const found = items.filter((i) => i.field.origin === 'found');
    return (
      <>
        {missing.length > 0 && (
          <div className={styles.section}>
            <div className={styles.groupBannerMissing}>
              <span>
                <AlertTriangle size={14} /> Needs your input ({missing.length} not in source files)
              </span>
              <span className={styles.fieldGroupHint}>
                Fill directly — never accept blank values
              </span>
            </div>
            {missing.map(renderFieldCard)}
          </div>
        )}

        {found.length > 0 && (
          <div className={styles.section}>
            <div className={styles.groupBannerFound}>
              <span>Found in source — verify ({found.length})</span>
              {!isDecided && canSubmit && (
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  onClick={() => confirmAllHighConfidence(found)}
                  data-testid="review-confirm-high-confidence-btn"
                >
                  <CheckCheck size={14} /> Confirm high-confidence
                </button>
              )}
            </div>
            {found.map(renderFieldCard)}
          </div>
        )}
      </>
    );
  };

  return (
    <div className={styles.workbenchShell} data-testid="learning-harness-review-view">
      {/* Top Bar */}
      <div className={styles.workbenchTopBar}>
        <div className={styles.actionGroup}>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={onBack}
            data-testid="review-back-btn"
          >
            <ArrowLeft size={14} /> Back to Queue
          </button>
          <div>
            <div className={styles.eyebrow}>
              Side-by-Side Deliverable &amp; Evidence Review · {review.status.toUpperCase()}
            </div>
            <h2 className={styles.sectionTitle}>{review.title}</h2>
          </div>
        </div>
        <div className={styles.actionGroup}>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={handleSaveGoldenExample}
            disabled={saveExampleMutation.isPending}
            data-testid="review-save-golden-btn"
          >
            <Sparkles size={14} /> Save as Golden Training Example
          </button>
        </div>
      </div>

      {bannerMsg && <div className={styles.quoteBox}>{bannerMsg}</div>}
      {errorMsg && <div className={styles.errorBox}>{errorMsg}</div>}

      {/* Main Split Grid */}
      <div className={styles.workbenchGrid}>
        {/* LEFT PANE: Deliverable Representation */}
        <div className={styles.reviewPane}>
          <div className={styles.viewSubTabs}>
            {views.map((v) => (
              <button
                key={v.viewId}
                type="button"
                className={`${styles.subTab} ${activeViewId === v.viewId ? styles.subTabActive : ''}`}
                onClick={() => setActiveViewId(v.viewId)}
                data-testid={`review-view-tab-${v.viewId}`}
              >
                {v.title}
              </button>
            ))}
            {pkg.summaryMarkdown && (
              <button
                type="button"
                className={`${styles.subTab} ${activeViewId === '__summary' ? styles.subTabActive : ''}`}
                onClick={() => setActiveViewId('__summary')}
                data-testid="review-view-tab-summary"
              >
                Executive Summary
              </button>
            )}
          </div>

          {activeViewId === '__summary' ? (
            <div className={styles.sourcePageText} data-testid="review-summary-markdown">
              {pkg.summaryMarkdown}
            </div>
          ) : activeView?.kind === 'sheet' ? (
            renderFieldGroups(
              activeView.rows.map((r) => ({
                viewId: activeView.viewId,
                sectionLabel: r.category,
                field: r.field,
              })),
            )
          ) : activeView?.kind === 'document' ? (
            renderFieldGroups(
              activeView.sections.flatMap((sec) =>
                sec.fields.map((f) => ({
                  viewId: activeView.viewId,
                  sectionLabel: sec.heading,
                  field: f,
                })),
              ),
            )
          ) : activeView?.kind === 'qa' ? (
            renderFieldGroups(
              activeView.items.map((item) => ({
                viewId: activeView.viewId,
                sectionLabel: item.category,
                field: {
                  fieldKey: item.qaId,
                  label: item.question,
                  origin: item.origin,
                  value: item.answer,
                  inputType: 'textarea',
                  confidence: item.confidence,
                  citation: item.citation,
                  skillPath: item.skillPath,
                },
              })),
            )
          ) : activeView?.kind === 'findings' ? (
            <div className={styles.section}>
              {activeView.items.map((finding) => (
                <div
                  key={finding.findingId}
                  className={styles.fieldCard}
                  onClick={() => finding.citation && jumpToCitation(finding.citation)}
                  data-testid={`review-finding-${finding.findingId}`}
                >
                  <div className={styles.fieldTop}>
                    <strong>{finding.title}</strong>
                    <span
                      className={`${styles.pill} ${
                        finding.severity === 'critical' || finding.severity === 'high'
                          ? styles.pillError
                          : finding.severity === 'medium'
                          ? styles.pillWarn
                          : ''
                      }`}
                    >
                      {finding.severity} · {finding.status}
                    </span>
                  </div>
                  <p className={styles.cardDesc}>{finding.detail}</p>
                  {finding.citation && (
                    <button
                      type="button"
                      className={styles.citationBtn}
                      onClick={(e) => {
                        e.stopPropagation();
                        jumpToCitation(finding.citation!);
                      }}
                      data-testid={`review-finding-citation-${finding.findingId}`}
                    >
                      <FileText size={12} /> {formatCitationLabel(finding.citation)}
                    </button>
                  )}
                </div>
              ))}
            </div>
          ) : null}

          {/* Promptfoo Pre-Flight Bar */}
          {review.promptfooSummary && (
            <div className={styles.promptfooBar} data-testid="review-promptfoo-bar">
              <div className={styles.promptfooRow}>
                <strong>Promptfoo Checks ({review.promptfooSummary.suiteRef})</strong>
                <span
                  className={`${styles.pill} ${
                    review.promptfooSummary.passedChecks === review.promptfooSummary.totalChecks
                      ? styles.pillSuccess
                      : styles.pillWarn
                  }`}
                >
                  {review.promptfooSummary.passedChecks}/{review.promptfooSummary.totalChecks} passed
                </span>
              </div>
              {review.promptfooSummary.checks.map((c) => (
                <div key={c.id} className={styles.promptfooRow}>
                  <span>
                    {c.passed ? '✓' : '⚠'} {c.description}
                  </span>
                  <span className={styles.fieldGroupHint}>{c.reason}</span>
                </div>
              ))}
            </div>
          )}

          {/* Sign-off Comment + Decision Footer */}
          <div className={styles.fieldGroup}>
            <label className={styles.fieldGroupLabel} htmlFor="review-overall-comment">
              Reviewer sign-off comment (optional)
            </label>
            <textarea
              id="review-overall-comment"
              className={styles.textarea}
              rows={2}
              value={reviewerComment}
              disabled={isDecided || !canSubmit}
              onChange={(e) => setReviewerComment(e.target.value)}
              placeholder="Summarize key changes or export instructions..."
              data-testid="review-comment-input"
            />
          </div>

          {!isDecided && canSubmit && (
            <div className={styles.cardFooter}>
              <button
                type="button"
                className={styles.dangerBtn}
                disabled={submitMutation.isPending}
                onClick={() => handleDecision('rejected')}
                data-testid="review-reject-btn"
              >
                <XCircle size={14} /> Reject
              </button>
              <button
                type="button"
                className={styles.primaryBtn}
                disabled={submitMutation.isPending}
                onClick={() => handleDecision('approved')}
                data-testid="review-approve-btn"
              >
                <Check size={14} />{' '}
                {submitMutation.isPending ? 'Submitting...' : 'Approve & Export Deliverables'}
              </button>
            </div>
          )}
        </div>

        {/* RIGHT PANE: Universal Source & Reference Evidence Inspector */}
        <div className={styles.evidencePane} data-testid="review-evidence-pane">
          <div className={styles.sectionHeader}>
            <div>
              <div className={styles.eyebrow}>Source &amp; Reference Evidence</div>
              <h3 className={styles.cardTitle}>
                {activeCitation?.sourceType === 'repo-file'
                  ? `Repository File: ${activeCitation.repoPath}`
                  : activeCitation?.sourceType === 'mcp-reference'
                  ? `MCP Reference: ${activeCitation.mcpServerName ?? 'Connected Server'}`
                  : selectedFile || sourcePagesQuery.data?.files[0]?.fileName || 'Source Document'}
              </h3>
            </div>
            {review.playbookRunId && (sourcePagesQuery.data?.files.length ?? 0) > 0 && (
              <a
                href={harnessSourceFileUrl(project, review.playbookRunId, activeSourceFileIndex)}
                target="_blank"
                rel="noopener noreferrer"
                className={styles.downloadLink}
                data-testid="review-open-original-file-link"
              >
                {/* data-testid-exempt — icon inside data-testid anchor */}
                Open original <ExternalLink size={12} />
              </a>
            )}
          </div>

          {activeCitation?.verbatimQuote && (
            <div className={styles.quoteBox} data-testid="review-active-quote">
              <strong>Cited excerpt:</strong> “{activeCitation.verbatimQuote}”
            </div>
          )}

          {activeCitation?.sourceType === 'repo-file' ? (
            <div className={styles.sourcePageText} data-testid="review-repo-file-preview">
              {repoFileQuery.isLoading
                ? 'Loading repository file...'
                : repoFileQuery.data?.content || 'Unable to load repository file.'}
            </div>
          ) : activeCitation?.sourceType === 'mcp-reference' ? (
            <div className={styles.fieldCard} data-testid="review-mcp-preview">
              <div className={styles.pillRow}>
                <span className={styles.pill}>
                  <Server size={12} /> {activeCitation.mcpServerName || 'MCP Server'}
                </span>
                {activeCitation.toolName && (
                  <span className={styles.pill}>Tool: {activeCitation.toolName}</span>
                )}
              </div>
              <div className={styles.sourcePageText}>
                {activeCitation.verbatimQuote || 'Reference verified via MCP server.'}
              </div>
            </div>
          ) : review.playbookRunId ? (
            <>
              <div className={styles.actionGroup}>
                {(sourcePagesQuery.data?.files.length ?? 0) > 1 && (
                  <select
                    className={styles.select}
                    value={selectedFile ?? sourcePagesQuery.data?.files[0]?.fileName ?? ''}
                    onChange={(e) => {
                      setSelectedFile(e.target.value);
                      setPageNumber(1);
                      setSubmittedSearch('');
                    }}
                    data-testid="review-source-file-select"
                  >
                    {sourcePagesQuery.data?.files.map((f) => (
                      <option key={f.fileName} value={f.fileName}>
                        {f.fileName} ({f.totalPages} pages)
                      </option>
                    ))}
                  </select>
                )}

                <input
                  className={styles.input}
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      setSubmittedSearch(searchInput);
                    }
                  }}
                  placeholder="Search inside document..."
                  data-testid="review-source-search-input"
                />
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  onClick={() => setSubmittedSearch(searchInput)}
                  data-testid="review-source-search-btn"
                >
                  <Search size={14} /> Find
                </button>
              </div>

              {!submittedSearch && (
                <div className={styles.sectionHeader}>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    disabled={pageNumber <= 1}
                    onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
                    data-testid="review-prev-page-btn"
                  >
                    <ChevronLeft size={14} /> Prev Page
                  </button>
                  <span className={styles.pill} data-testid="review-page-indicator">
                    Page {activePage?.pageNum ?? pageNumber} of{' '}
                    {sourcePagesQuery.data?.totalPages ?? '?'}
                  </span>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    disabled={
                      sourcePagesQuery.data !== undefined &&
                      pageNumber >= sourcePagesQuery.data.totalPages
                    }
                    onClick={() => setPageNumber((p) => p + 1)}
                    data-testid="review-next-page-btn"
                  >
                    Next Page <ChevronRight size={14} />
                  </button>
                </div>
              )}

              {sourcePagesQuery.isLoading ? (
                <div className={styles.emptyState}>Loading extracted source pages...</div>
              ) : submittedSearch ? (
                <div className={styles.section}>
                  <div className={styles.sectionHeader}>
                    <span className={styles.fieldGroupHint}>
                      {sourcePagesQuery.data?.pages.length ?? 0} matching page(s) for “{submittedSearch}”
                    </span>
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      onClick={() => {
                        setSubmittedSearch('');
                        setSearchInput('');
                      }}
                      data-testid="review-clear-search-btn"
                    >
                      Clear Search
                    </button>
                  </div>
                  {(sourcePagesQuery.data?.pages ?? []).map((p) => (
                    <div key={`${p.file}-${p.pageNum}`} className={styles.fieldCard}>
                      <div className={styles.fieldTop}>
                        <strong>
                          {p.file} · Page {p.pageNum}
                        </strong>
                        <button
                          type="button"
                          className={styles.citationBtn}
                          onClick={() => {
                            setSelectedFile(p.file);
                            setPageNumber(p.pageNum);
                            setSubmittedSearch('');
                          }}
                          data-testid={`review-jump-page-${p.pageNum}`}
                        >
                          Open page
                        </button>
                      </div>
                      <div className={styles.sourcePageText}>
                        {renderHighlightedText(p.text.slice(0, 900), submittedSearch)}
                      </div>
                    </div>
                  ))}
                </div>
              ) : activePage ? (
                <div className={styles.sourcePageText} data-testid="review-source-page-text">
                  {renderHighlightedText(activePage.text, activeCitation?.verbatimQuote)}
                </div>
              ) : (
                <div className={styles.emptyState}>
                  No ingested document pages found for this run yet.
                </div>
              )}
            </>
          ) : (
            <div className={styles.emptyState}>
              Select any citation badge on the left to inspect its repository rule, uploaded document page, or MCP reference.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
