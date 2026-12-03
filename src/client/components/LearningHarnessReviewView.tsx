import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  CheckCheck,
  Columns2,
  FileText,
  Flag,
  HelpCircle,
  Keyboard,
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
  useCreateTrainingExample,
  useSubmitHarnessReview,
} from '../hooks/useLearningHarness';
import {
  LearningHarnessEvidenceViewer,
  type DocumentHotspot,
  type ReferencedMcpEntry,
  type ReferencedRepoEntry,
} from './LearningHarnessEvidenceViewer';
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
  touchedByUser: boolean;
  overrideCitation?: HarnessCitation;
}

type TriageFilter = 'needs_action' | 'flagged' | 'verified' | 'all';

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

function explainWhyNeedsReview(
  field: HarnessReviewField,
  draft: FieldDraft | undefined,
  failedRuleLabels: string[],
): { needsAction: boolean; severity: 'critical' | 'attention' | 'confirmed'; reason: string } {
  if (draft?.action === 'flagged_wrong') {
    return { needsAction: true, severity: 'critical', reason: 'Flagged wrong by reviewer' };
  }
  if (draft?.action === 'missing_context') {
    return {
      needsAction: true,
      severity: 'attention',
      reason: 'Marked unresolved — needs clarification / external info',
    };
  }
  if (failedRuleLabels.length > 0) {
    return {
      needsAction: true,
      severity: 'critical',
      reason: `Fails Promptfoo check: ${failedRuleLabels[0]}`,
    };
  }
  if (field.origin === 'missing_from_source') {
    if (draft?.value.trim()) {
      return { needsAction: false, severity: 'confirmed', reason: 'Filled by reviewer' };
    }
    return {
      needsAction: true,
      severity: 'attention',
      reason: 'Not in source files — human input required',
    };
  }
  if (draft?.touchedByUser) {
    return {
      needsAction: false,
      severity: 'confirmed',
      reason: draft.action === 'edited' ? 'Edited by reviewer' : 'Confirmed by reviewer',
    };
  }
  if (field.confidence === 'low' || field.confidence === 'medium') {
    return {
      needsAction: true,
      severity: 'attention',
      reason: `${field.confidence === 'low' ? 'Low' : 'Medium'} confidence extraction — verify against source`,
    };
  }
  if (!field.citation) {
    return {
      needsAction: true,
      severity: 'attention',
      reason: 'Missing source citation — verify before export',
    };
  }
  return { needsAction: false, severity: 'confirmed', reason: 'High-confidence with source citation' };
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

  const [activeViewId, setActiveViewId] = useState<string>(views[0]?.viewId ?? '__summary');
  // data-testid-exempt — TypeScript generic type parameter, not JSX
  const [triageFilter, setTriageFilter] = useState<TriageFilter>('all');
  const [drafts, setDrafts] = useState<Record<string, FieldDraft>>({});
  const [selectedFieldKey, setSelectedFieldKey] = useState<string | null>(
    allFields[0]?.field.fieldKey ?? null,
  );
  const [splitPercent, setSplitPercent] = useState<number>(54);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const draggingSplitRef = useRef<boolean>(false);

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
  const [reviewerComment, setReviewerComment] = useState('');
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const submitMutation = useSubmitHarnessReview(project);
  const saveExampleMutation = useCreateTrainingExample(project);

  // Initialize field drafts from review package + existing corrections
  useEffect(() => {
    const existingByKey = new Map(review.corrections.map((c) => [c.fieldKey, c]));
    const next: Record<string, FieldDraft> = {};
    for (const { field } of allFields) {
      const saved = existingByKey.get(field.fieldKey);
      if (saved) {
        next[field.fieldKey] = {
          action: saved.action,
          value:
            saved.humanValue === null || saved.humanValue === undefined
              ? ''
              : String(saved.humanValue),
          reasonCode: (saved.reasonCode as HarnessReasonCode) || undefined,
          note: saved.reasonNote ?? '',
          touchedByUser: true,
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
          touchedByUser: false,
        };
      }
    }
    setDrafts(next);
  }, [allFields, review.corrections]);

  // Drag handler for resizable split divider
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingSplitRef.current || !splitContainerRef.current) return;
      const rect = splitContainerRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      setSplitPercent(Math.max(32, Math.min(72, Math.round(pct))));
    };
    const onUp = () => {
      draggingSplitRef.current = false;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  // Map Promptfoo failed checks to affected fields by label match
  const failedChecksByFieldKey = useMemo(() => {
    const map = new Map<string, string[]>();
    const failedChecks = (review.promptfooSummary?.checks ?? []).filter((c) => !c.passed);
    for (const { field } of allFields) {
      const hits: string[] = [];
      for (const check of failedChecks) {
        const reason = (check.reason ?? '').toLowerCase();
        if (
          reason.includes(field.label.toLowerCase()) ||
          reason.includes(field.fieldKey.toLowerCase())
        ) {
          hits.push(check.description);
        }
      }
      if (hits.length > 0) map.set(field.fieldKey, hits);
    }
    return map;
  }, [allFields, review.promptfooSummary]);

  // Build full-document citation hotspots + repo & MCP reference lists for the left pane
  const { hotspots, repoReferences, mcpReferences } = useMemo(() => {
    const hs: DocumentHotspot[] = [];
    const repoMap = new Map<string, ReferencedRepoEntry>();
    const mcps: ReferencedMcpEntry[] = [];

    const registerCitation = (
      citation: HarnessCitation | undefined,
      meta: { id: string; label: string; fieldKey?: string; severity: DocumentHotspot['severity'] },
    ) => {
      if (!citation) return;
      if (citation.sourceType === 'uploaded-document' && citation.pageNum) {
        hs.push({
          id: meta.id,
          fileName: citation.fileName || pkg.sourceFiles[0]?.fileName || '',
          pageNum: citation.pageNum,
          label: meta.label,
          fieldKey: meta.fieldKey,
          quote: citation.verbatimQuote,
          severity: meta.severity,
        });
      } else if (citation.sourceType === 'repo-file' && citation.repoPath) {
        const cur = repoMap.get(citation.repoPath);
        if (cur) cur.citationCount += 1;
        else
          repoMap.set(citation.repoPath, {
            repoPath: citation.repoPath,
            label: citation.sectionRef || citation.repoPath,
            citationCount: 1,
          });
      } else if (citation.sourceType === 'mcp-reference') {
        mcps.push({
          key: meta.id,
          serverName: citation.mcpServerName || 'MCP Server',
          toolName: citation.toolName,
          recordLabel: citation.recordLabel || meta.label,
          quote: citation.verbatimQuote,
          fieldKey: meta.fieldKey,
        });
      }
    };

    for (const { field } of allFields) {
      const draft = drafts[field.fieldKey];
      const diag = explainWhyNeedsReview(
        field,
        draft,
        failedChecksByFieldKey.get(field.fieldKey) ?? [],
      );
      registerCitation(draft?.overrideCitation ?? field.citation, {
        id: `field-${field.fieldKey}`,
        label: field.label,
        fieldKey: field.fieldKey,
        severity: diag.severity,
      });
    }

    for (const v of views) {
      if (v.kind === 'findings') {
        for (const item of v.items) {
          registerCitation(item.citation, {
            id: `finding-${item.findingId}`,
            label: item.title,
            severity:
              item.severity === 'critical' || item.severity === 'high'
                ? 'critical'
                : item.status === 'pass'
                ? 'confirmed'
                : 'attention',
          });
        }
      }
    }

    return { hotspots: hs, repoReferences: [...repoMap.values()], mcpReferences: mcps };
  }, [allFields, drafts, failedChecksByFieldKey, pkg.sourceFiles, views]);

  // Triage counts across all fields
  const triageStats = useMemo(() => {
    let needsAction = 0;
    let flagged = 0;
    let verified = 0;
    let highConfidenceUnconfirmed = 0;

    for (const { field } of allFields) {
      const draft = drafts[field.fieldKey];
      const diag = explainWhyNeedsReview(
        field,
        draft,
        failedChecksByFieldKey.get(field.fieldKey) ?? [],
      );
      if (diag.severity === 'critical') flagged += 1;
      if (diag.needsAction) needsAction += 1;
      else verified += 1;
      if (field.origin === 'found' && field.confidence === 'high' && !draft?.touchedByUser) {
        highConfidenceUnconfirmed += 1;
      }
    }
    return {
      total: allFields.length,
      needsAction,
      flagged,
      verified,
      highConfidenceUnconfirmed,
    };
  }, [allFields, drafts, failedChecksByFieldKey]);

  const jumpToField = useCallback(
    (fieldKey: string) => {
      setSelectedFieldKey(fieldKey);
      const match = allFields.find((f) => f.field.fieldKey === fieldKey);
      if (!match) return;
      setActiveViewId(match.viewId);
      const cit = drafts[fieldKey]?.overrideCitation ?? match.field.citation;
      if (cit) setActiveCitation(cit);
    },
    [allFields, drafts],
  );

  const updateDraft = useCallback((field: HarnessReviewField, patch: Partial<FieldDraft>) => {
    setDrafts((prev) => {
      const current = prev[field.fieldKey] ?? {
        action: field.origin === 'missing_from_source' ? 'filled' : 'confirmed',
        value:
          field.origin === 'missing_from_source' || field.value == null ? '' : String(field.value),
        note: '',
        touchedByUser: false,
      };
      const merged: FieldDraft = { ...current, ...patch, touchedByUser: true };
      if (
        patch.value !== undefined &&
        field.origin === 'found' &&
        merged.action !== 'flagged_wrong' &&
        merged.action !== 'missing_context'
      ) {
        const aiStr = field.value == null ? '' : String(field.value);
        merged.action = patch.value.trim() !== aiStr.trim() ? 'edited' : 'confirmed';
      }
      return { ...prev, [field.fieldKey]: merged };
    });
  }, []);

  // Keyboard-first triage shortcuts (J/K navigate, C confirm, F flag)
  useEffect(() => {
    if (review.status !== 'pending' || !canSubmit) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (!allFields.length) return;

      const currentIdx = allFields.findIndex((f) => f.field.fieldKey === selectedFieldKey);
      if (e.key === 'j' || e.key === 'J') {
        e.preventDefault();
        const nextIdx = (currentIdx + 1) % allFields.length;
        jumpToField(allFields[nextIdx].field.fieldKey);
      } else if (e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        const prevIdx = (currentIdx - 1 + allFields.length) % allFields.length;
        jumpToField(allFields[prevIdx].field.fieldKey);
      } else if ((e.key === 'c' || e.key === 'C') && currentIdx >= 0) {
        const f = allFields[currentIdx].field;
        if (f.origin === 'found') {
          e.preventDefault();
          updateDraft(f, {
            action: 'confirmed',
            value: f.value == null ? '' : String(f.value),
          });
        }
      } else if ((e.key === 'f' || e.key === 'F') && currentIdx >= 0) {
        const f = allFields[currentIdx].field;
        if (f.origin === 'found') {
          e.preventDefault();
          updateDraft(f, { action: 'flagged_wrong' });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [allFields, canSubmit, jumpToField, review.status, selectedFieldKey, updateDraft]);

  const confirmAllHighConfidence = () => {
    setDrafts((prev) => {
      const next = { ...prev };
      for (const { field } of allFields) {
        if (field.origin === 'found' && field.confidence === 'high') {
          next[field.fieldKey] = {
            ...(next[field.fieldKey] ?? {
              value: String(field.value ?? ''),
              note: '',
              touchedByUser: true,
            }),
            action: 'confirmed',
            value: field.value == null ? '' : String(field.value),
            touchedByUser: true,
          };
        }
      }
      return next;
    });
    setBannerMsg('Confirmed all high-confidence AI findings.');
  };

  const handleApplySelectedTextToField = (selectedText: string, citation: HarnessCitation) => {
    const targetItem =
      allFields.find((f) => f.field.fieldKey === selectedFieldKey) ?? allFields[0];
    if (!targetItem) return;
    updateDraft(targetItem.field, {
      value: selectedText,
      action: targetItem.field.origin === 'missing_from_source' ? 'filled' : 'edited',
      overrideCitation: citation,
    });
    setActiveCitation(citation);
    setBannerMsg(`Filled “${targetItem.field.label}” directly from source selection.`);
  };

  const handleDecision = async (decision: 'approved' | 'rejected') => {
    setErrorMsg(null);
    setBannerMsg(null);
    const corrections: HarnessFieldCorrectionInput[] = allFields.map(({ viewId, field }) => {
      const draft = drafts[field.fieldKey] ?? {
        action: field.origin === 'missing_from_source' ? 'filled' : 'confirmed',
        value:
          field.origin === 'missing_from_source' || field.value == null ? '' : String(field.value),
        note: '',
        touchedByUser: false,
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
        citation: draft.overrideCitation ?? field.citation ?? null,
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
      .map((item) => drafts[item.field.fieldKey]?.overrideCitation ?? item.field.citation)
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
  const isAwaitingPreGate = !isDecided && Boolean(review.playbookRunId) && !review.gateStepRunId;
  const activeView = views.find((v) => v.viewId === activeViewId) ?? views[0] ?? null;
  const selectedFieldItem = allFields.find((f) => f.field.fieldKey === selectedFieldKey) ?? null;

  const filterItems = (items: FlattenedFieldItem[]) =>
    items.filter(({ field }) => {
      const diag = explainWhyNeedsReview(
        field,
        drafts[field.fieldKey],
        failedChecksByFieldKey.get(field.fieldKey) ?? [],
      );
      if (triageFilter === 'needs_action') return diag.needsAction;
      if (triageFilter === 'flagged') return diag.severity === 'critical';
      if (triageFilter === 'verified') return !diag.needsAction;
      return true;
    });

  const renderFieldInput = (field: HarnessReviewField, draft: FieldDraft) => {
    if (field.inputType === 'select' && field.options && field.options.length > 0) {
      return (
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
      );
    }
    if (field.inputType === 'textarea') {
      return (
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
      );
    }
    return (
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
    );
  };

  const renderReasonBlock = (field: HarnessReviewField, draft: FieldDraft) => {
    const needsReason =
      (field.origin === 'found' &&
        (draft.action === 'edited' || draft.action === 'flagged_wrong')) ||
      draft.action === 'missing_context';
    if (!needsReason) return null;
    return (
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
    );
  };

  const renderFieldCard = (item: FlattenedFieldItem) => {
    const { field } = item;
    const draft = drafts[field.fieldKey] ?? {
      action: field.origin === 'missing_from_source' ? 'filled' : 'confirmed',
      value: field.origin === 'missing_from_source' || field.value == null ? '' : String(field.value),
      note: '',
      touchedByUser: false,
    };
    const isSelected = selectedFieldKey === field.fieldKey;
    const diag = explainWhyNeedsReview(
      field,
      draft,
      failedChecksByFieldKey.get(field.fieldKey) ?? [],
    );
    const activeCit = draft.overrideCitation ?? field.citation;
    const dotClass =
      diag.severity === 'critical'
        ? styles.dotCritical
        : diag.severity === 'confirmed'
        ? styles.dotConfirmed
        : styles.dotAttention;

    return (
      <div
        key={field.fieldKey}
        className={`${styles.fieldCard} ${isSelected ? styles.fieldCardActive : ''}`}
        onClick={() => {
          setSelectedFieldKey(field.fieldKey);
          if (activeCit) setActiveCitation(activeCit);
        }}
        data-testid={`review-field-${field.fieldKey}`}
      >
        <div className={styles.fieldTop}>
          <div className={styles.fieldLabelRow}>
            <span className={`${styles.statusDot} ${dotClass}`} />
            <div>
              <div className={styles.fieldLabel}>{field.label}</div>
              <div className={styles.whyBadge} data-testid={`review-why-${field.fieldKey}`}>
                {diag.reason}
              </div>
            </div>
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
                {field.confidence ? `${field.confidence} confidence` : 'Found'}
              </span>
            )}
          </div>
        </div>

        {renderFieldInput(field, draft)}

        <div className={styles.cardFooter}>
          <div className={styles.pillRow}>
            {activeCit ? (
              <button
                type="button"
                className={styles.citationBtn}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedFieldKey(field.fieldKey);
                  setActiveCitation(activeCit);
                }}
                data-testid={`review-citation-${field.fieldKey}`}
              >
                {activeCit.sourceType === 'mcp-reference' ? (
                  <Server size={12} />
                ) : activeCit.sourceType === 'repo-file' ? (
                  <BookOpen size={12} />
                ) : (
                  <FileText size={12} />
                )}
                {formatCitationLabel(activeCit)}
              </button>
            ) : (
              <span className={styles.fieldGroupHint}>
                Highlight text on the left to fill &amp; cite automatically
              </span>
            )}
          </div>

          {!isDecided && canSubmit && (
            <div className={styles.actionGroup}>
              {field.origin === 'found' && (
                <>
                  <button
                    type="button"
                    className={`${styles.actionChip} ${draft.action === 'confirmed' && draft.touchedByUser ? styles.actionChipActive : ''}`}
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
                </>
              )}
              <button
                type="button"
                className={`${styles.actionChip} ${draft.action === 'missing_context' ? styles.actionChipActive : ''}`}
                title="Leave unresolved rather than guessing"
                onClick={(e) => {
                  e.stopPropagation();
                  updateDraft(field, { action: 'missing_context' });
                }}
                data-testid={`review-unresolved-${field.fieldKey}`}
              >
                <HelpCircle size={12} /> Needs Info
              </button>
            </div>
          )}
        </div>

        {renderReasonBlock(field, draft)}
      </div>
    );
  };

  const renderSheetTable = (items: FlattenedFieldItem[]) => {
    const filtered = filterItems(items);
    const missing = filtered.filter((i) => i.field.origin === 'missing_from_source');
    const found = filtered.filter((i) => i.field.origin === 'found');

    return (
      <div className={styles.section}>
        {missing.length > 0 && (
          <div className={styles.section}>
            <div className={styles.groupBannerMissing}>
              <span>
                <AlertTriangle size={14} /> Needs your input ({missing.length} not in source files)
              </span>
              <span className={styles.fieldGroupHint}>Fill directly or mark Needs Info</span>
            </div>
            {missing.map(renderFieldCard)}
          </div>
        )}

        {found.length > 0 && (
          <div className={styles.section}>
            <div className={styles.groupBannerFound}>
              <span>Found in source — verify ({found.length})</span>
              {!isDecided && canSubmit && triageStats.highConfidenceUnconfirmed > 0 && (
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  onClick={confirmAllHighConfidence}
                  data-testid="review-confirm-high-confidence-btn"
                >
                  <CheckCheck size={14} /> Confirm high-confidence (
                  {triageStats.highConfidenceUnconfirmed})
                </button>
              )}
            </div>

            <div className={styles.scorecardTableWrap}>
              <table className={styles.scorecardTable} data-testid="review-scorecard-table">
                <thead>
                  <tr>
                    <th>Criterion &amp; Why</th>
                    <th>Answer</th>
                    <th>Evidence</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {found.map(({ field, sectionLabel }) => {
                    const draft = drafts[field.fieldKey] ?? {
                      action: 'confirmed',
                      value: field.value == null ? '' : String(field.value),
                      note: '',
                      touchedByUser: false,
                    };
                    const isSelected = selectedFieldKey === field.fieldKey;
                    const diag = explainWhyNeedsReview(
                      field,
                      draft,
                      failedChecksByFieldKey.get(field.fieldKey) ?? [],
                    );
                    const activeCit = draft.overrideCitation ?? field.citation;
                    const dotClass =
                      diag.severity === 'critical'
                        ? styles.dotCritical
                        : diag.severity === 'confirmed'
                        ? styles.dotConfirmed
                        : styles.dotAttention;
                    const showReason =
                      draft.action === 'edited' ||
                      draft.action === 'flagged_wrong' ||
                      draft.action === 'missing_context';

                    return (
                      <React.Fragment key={field.fieldKey}>
                        <tr
                          className={isSelected ? styles.scorecardRowActive : styles.scorecardRow}
                          onClick={() => {
                            setSelectedFieldKey(field.fieldKey);
                            if (activeCit) setActiveCitation(activeCit);
                          }}
                          data-testid={`review-field-${field.fieldKey}`}
                        >
                          <td>
                            <div className={styles.fieldLabelRow}>
                              <span className={`${styles.statusDot} ${dotClass}`} />
                              <div>
                                <div className={styles.fieldLabel}>{field.label}</div>
                                <div className={styles.fieldGroupHint}>
                                  {sectionLabel}
                                  {field.exportTarget?.cell
                                    ? ` · ${field.exportTarget.cell}`
                                    : ''}
                                </div>
                                <div
                                  className={styles.whyBadge}
                                  data-testid={`review-why-${field.fieldKey}`}
                                >
                                  {diag.reason}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className={styles.scorecardInputCell}>
                            {renderFieldInput(field, draft)}
                          </td>
                          <td>
                            {activeCit ? (
                              <button
                                type="button"
                                className={styles.citationBtn}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedFieldKey(field.fieldKey);
                                  setActiveCitation(activeCit);
                                }}
                                data-testid={`review-citation-${field.fieldKey}`}
                              >
                                {activeCit.sourceType === 'mcp-reference' ? (
                                  <Server size={11} />
                                ) : activeCit.sourceType === 'repo-file' ? (
                                  <BookOpen size={11} />
                                ) : (
                                  <FileText size={11} />
                                )}
                                {formatCitationLabel(activeCit)}
                              </button>
                            ) : (
                              <span className={styles.fieldGroupHint}>Uncited</span>
                            )}
                          </td>
                          <td>
                            {!isDecided && canSubmit && (
                              <div className={styles.actionGroup}>
                                <button
                                  type="button"
                                  className={`${styles.actionChip} ${draft.action === 'confirmed' && draft.touchedByUser ? styles.actionChipActive : ''}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    updateDraft(field, {
                                      action: 'confirmed',
                                      value: field.value == null ? '' : String(field.value),
                                    });
                                  }}
                                  data-testid={`review-confirm-${field.fieldKey}`}
                                >
                                  <Check size={12} />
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
                                  <Flag size={12} />
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                        {showReason && (
                          <tr className={styles.scorecardReasonTr}>
                            <td colSpan={4}>{renderReasonBlock(field, draft)}</td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {filtered.length === 0 && (
          <div className={styles.emptyState}>
            No items match this filter — switch to “All Items” above to inspect everything.
          </div>
        )}
      </div>
    );
  };

  const progressPct =
    triageStats.total > 0 ? Math.round((triageStats.verified / triageStats.total) * 100) : 100;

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
            <ArrowLeft size={14} /> Back
          </button>
          <div>
            <div className={styles.eyebrow}>
              Side-by-Side Grounded Review · {review.status.toUpperCase()}
            </div>
            <h2 className={styles.sectionTitle}>{review.title}</h2>
          </div>
        </div>

        <div className={styles.actionGroup}>
          <span className={styles.pill} title="Use keyboard shortcuts when not typing">
            <Keyboard size={12} /> J/K next · C confirm · F flag
          </span>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={() => setSplitPercent((p) => (p === 54 ? 65 : p === 65 ? 42 : 54))}
            title="Cycle split layout width"
            data-testid="review-cycle-split-btn"
          >
            <Columns2 size={14} /> {splitPercent}/{100 - splitPercent}
          </button>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={handleSaveGoldenExample}
            disabled={saveExampleMutation.isPending}
            data-testid="review-save-golden-btn"
          >
            <Sparkles size={14} /> Save Golden Example
          </button>
        </div>
      </div>

      {/* Review Progress & Triage Filter Bar */}
      <div className={styles.triageStrip} data-testid="review-triage-strip">
        <div className={styles.triageProgressBlock}>
          <div className={styles.sectionHeader}>
            <span className={styles.fieldGroupLabel}>
              Review Progress: {triageStats.verified} of {triageStats.total} ready ({progressPct}%)
            </span>
            {triageStats.needsAction > 0 && (
              <span className={`${styles.pill} ${styles.pillWarn}`}>
                {triageStats.needsAction} need attention
              </span>
            )}
          </div>
          <div className={styles.progressTrack}>
            <div className={styles.progressFill} style={{ width: `${progressPct}%` }} />
          </div>
        </div>

        <div className={styles.chipRow}>
          {(
            [
              { key: 'needs_action' as const, label: `Needs Action (${triageStats.needsAction})` },
              { key: 'flagged' as const, label: `Issues (${triageStats.flagged})` },
              { key: 'verified' as const, label: `Ready (${triageStats.verified})` },
              { key: 'all' as const, label: `All (${triageStats.total})` },
            ] as const
          ).map((pill) => (
            <button
              key={pill.key}
              type="button"
              className={`${styles.reasonChip} ${triageFilter === pill.key ? styles.reasonChipActive : ''}`}
              onClick={() => setTriageFilter(pill.key)}
              data-testid={`triage-filter-${pill.key}`}
            >
              {pill.label}
            </button>
          ))}
        </div>
      </div>

      {isAwaitingPreGate && (
        <div className={styles.quoteBox} data-testid="review-awaiting-pregate-banner">
          AI extraction is still running on this Playbook. Draft answers and citations will appear
          automatically once the run reaches the human approval gate.
        </div>
      )}
      {bannerMsg && <div className={styles.quoteBox}>{bannerMsg}</div>}
      {errorMsg && <div className={styles.errorBox}>{errorMsg}</div>}

      {/* Industry-Standard Split Workbench: LEFT = Full Source & Reference Evidence, RIGHT = Deliverable & Triage */}
      <div
        ref={splitContainerRef}
        className={styles.splitWorkbench}
        style={{
          gridTemplateColumns: `minmax(360px, ${splitPercent}%) 8px minmax(340px, ${100 - splitPercent}%)`,
        }}
      >
        {/* LEFT PANE: Full-Picture Document & Multi-Source Reference Viewer */}
        <LearningHarnessEvidenceViewer
          project={project}
          playbookRunId={review.playbookRunId}
          sourceFiles={pkg.sourceFiles}
          hotspots={hotspots}
          repoReferences={repoReferences}
          mcpReferences={mcpReferences}
          activeCitation={activeCitation}
          selectedFieldLabel={selectedFieldItem?.field.label ?? null}
          onSelectField={jumpToField}
          onApplySelectedTextToField={
            !isDecided && canSubmit ? handleApplySelectedTextToField : undefined
          }
        />

        {/* DRAGGABLE RESIZE DIVIDER */}
        {/* data-testid-exempt — layout resize separator */}
        <div
          className={styles.splitHandle}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize source and review panes"
          onMouseDown={() => {
            draggingSplitRef.current = true;
          }}
        />

        {/* RIGHT PANE: Mode-Native Deliverable & Triage Workbench */}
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
                Executive Brief
              </button>
            )}
          </div>

          {activeViewId === '__summary' ? (
            <div className={styles.markdownDocSurface} data-testid="review-summary-markdown">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{pkg.summaryMarkdown}</ReactMarkdown>
            </div>
          ) : activeView?.kind === 'sheet' ? (
            renderSheetTable(
              activeView.rows.map((r) => ({
                viewId: activeView.viewId,
                sectionLabel: r.category,
                field: r.field,
              })),
            )
          ) : activeView?.kind === 'document' ? (
            <div className={styles.section}>
              {filterItems(
                activeView.sections.flatMap((sec) =>
                  sec.fields.map((f) => ({
                    viewId: activeView.viewId,
                    sectionLabel: sec.heading,
                    field: f,
                  })),
                ),
              ).map(renderFieldCard)}
            </div>
          ) : activeView?.kind === 'qa' ? (
            <div className={styles.section}>
              {filterItems(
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
              ).map(renderFieldCard)}
            </div>
          ) : activeView?.kind === 'findings' ? (
            <div className={styles.section}>
              {activeView.items.map((finding) => (
                <div
                  key={finding.findingId}
                  className={styles.fieldCard}
                  onClick={() => finding.citation && setActiveCitation(finding.citation)}
                  data-testid={`review-finding-${finding.findingId}`}
                >
                  <div className={styles.fieldTop}>
                    <div className={styles.fieldLabelRow}>
                      <span
                        className={`${styles.statusDot} ${
                          finding.severity === 'critical' || finding.severity === 'high'
                            ? styles.dotCritical
                            : finding.status === 'pass'
                            ? styles.dotConfirmed
                            : styles.dotAttention
                        }`}
                      />
                      <strong>{finding.title}</strong>
                    </div>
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
                        setActiveCitation(finding.citation!);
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
                disabled={submitMutation.isPending || isAwaitingPreGate}
                onClick={() => handleDecision('approved')}
                data-testid="review-approve-btn"
              >
                <Check size={14} />{' '}
                {submitMutation.isPending
                  ? 'Submitting...'
                  : isAwaitingPreGate
                  ? 'Waiting for AI Extraction...'
                  : 'Approve & Export Deliverables'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
