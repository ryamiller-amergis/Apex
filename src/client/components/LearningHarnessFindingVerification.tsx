import React, { useEffect } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import type {
  HarnessCitation,
  HarnessFindingDecision,
  HarnessFindingItem,
  HarnessMissedFinding,
  HarnessSourceFileMeta,
} from '../../shared/types/learningHarness';
import styles from './LearningHarnessPage.module.css';

export function citationQuality(citation: HarnessCitation): string {
  switch (citation.matchQuality) {
    case 'exact':
      return 'Exact match';
    case 'possible':
      return 'Possible match';
    case 'page-only':
      return 'Page only';
    default:
      return citation.pageNum && !citation.verbatimQuote?.trim()
        ? 'Page only'
        : 'Match not verified';
  }
}

const verdicts = {
  supported: 'Yes',
  unsupported: 'No',
  uncertain: "Can't tell",
} as const;
const reasons = {
  'wrong-passage': 'Wrong passage',
  'wrong-conclusion': 'Wrong conclusion',
} as const;
type Verdict = keyof typeof verdicts;
type Reason = keyof typeof reasons;

interface FindingCardProps {
  finding: HarnessFindingItem;
  viewId: string;
  decision?: HarnessFindingDecision;
  selected: boolean;
  editable: boolean;
  finalized: boolean;
  citationLabel?: string;
  onSelect: () => void;
  onChange: (decision: HarnessFindingDecision) => void;
  'data-testid': string;
}

export const FindingCard: React.FC<FindingCardProps> = ({
  finding,
  viewId,
  decision,
  selected,
  editable,
  finalized,
  citationLabel,
  onSelect,
  onChange,
  'data-testid': testId,
}) => (
  <div
    className={`${styles.fieldCard} ${selected ? styles.fieldCardActive : ''}`}
    data-testid={testId}
    onClick={onSelect}
    onFocus={onSelect}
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
        {finding.severity}
        {finding.severity === 'low' && ' · Optional'}
      </span>
    </div>
    <p className={styles.cardDesc}>{finding.detail}</p>
    <span className={styles.whyBadge}>
      {decision
        ? {
            supported: 'Supported',
            unsupported: 'Not supported',
            uncertain: 'Uncertain',
          }[decision.verdict]
        : finalized
          ? 'No verification recorded'
          : 'Flagged for review'}
    </span>
    {finding.citation ? (
      <>
        <button
          type="button"
          className={styles.citationBtn}
          onClick={onSelect}
          data-testid={`review-finding-citation-${finding.findingId}`}
        >
          {citationLabel} · {citationQuality(finding.citation)}
        </button>
        {finding.citation.verbatimQuote && (
          <blockquote className={styles.quoteBox}>{finding.citation.verbatimQuote}</blockquote>
        )}
      </>
    ) : (
      <span className={styles.fieldGroupHint}>No source cited</span>
    )}
    {editable ? (
      <>
        <span className={styles.fieldGroupLabel}>Does the source support this finding?</span>
        <div className={styles.chipRow}>
          {(Object.keys(verdicts) as Verdict[]).map((verdict) => (
            <button
              type="button"
              key={verdict}
              aria-pressed={decision?.verdict === verdict}
              className={`${styles.actionChip} ${decision?.verdict === verdict ? styles.actionChipActive : ''}`}
              data-testid={`review-finding-${finding.findingId}-${verdict}`}
              onClick={() =>
                onChange(
                  decision?.verdict === verdict
                    ? decision
                    : {
                        viewId,
                        findingId: finding.findingId,
                        verdict,
                        ...(decision?.note && { note: decision.note }),
                      },
                )
              }
            >
              {verdicts[verdict]}
            </button>
          ))}
        </div>
        {decision?.verdict === 'unsupported' && (
          <>
            <span className={styles.fieldGroupHint}>What was wrong?</span>
            <div className={styles.chipRow}>
              {(Object.keys(reasons) as Reason[]).map((reason) => (
                <button
                  type="button"
                  key={reason}
                  aria-pressed={reason === decision.reason}
                  className={`${styles.reasonChip} ${decision.reason === reason ? styles.reasonChipActive : ''}`}
                  data-testid={`review-finding-${finding.findingId}-${reason}`}
                  onClick={() => onChange({ ...decision, reason })}
                >
                  {reasons[reason]}
                </button>
              ))}
            </div>
          </>
        )}
        {decision && (
          <label>
            Verification note (optional)
            <input
              className={styles.input}
              value={decision.note ?? ''}
              data-testid={`review-finding-note-${finding.findingId}`}
              onChange={(e) => onChange({ ...decision, note: e.target.value })}
            />
          </label>
        )}
      </>
    ) : (
      decision?.reason && <span>{reasons[decision.reason]}</span>
    )}
    {!editable && decision?.note && <p>{decision.note}</p>}
  </div>
);

const missedFindingSchema = z
  .object({
    title: z.string().trim().min(1, 'Enter the missed finding.'),
    severity: z.enum(['critical', 'high', 'medium', 'low']),
    source: z.string().min(1, 'Choose a source.'),
    path: z.string().trim(),
    excerpt: z.string().trim().min(1, 'Enter the source passage.'),
    page: z.string().trim(),
    sheet: z.string().trim(),
  })
  .superRefine((v, ctx) => {
    if ((v.source === 'repo' || v.source === 'mcp') && !v.path) {
      ctx.addIssue({
        code: 'custom',
        path: ['path'],
        message: v.source === 'repo' ? 'Enter the repository path.' : 'Enter the server name.',
      });
    } else if (v.source && v.source !== 'repo' && v.source !== 'mcp') {
      if (!v.sheet && !v.page)
        ctx.addIssue({
          code: 'custom',
          path: ['page'],
          message: 'Enter a page or sheet.',
        });
      if (v.page && !/^[1-9]\d*$/.test(v.page))
        ctx.addIssue({
          code: 'custom',
          path: ['page'],
          message: 'Enter a positive page number.',
        });
    }
  });

interface MissedFindingFormProps {
  files: HarnessSourceFileMeta[];
  onAdd: (finding: HarnessMissedFinding) => void;
  onCancel: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  'data-testid': string;
}

export const MissedFindingForm: React.FC<MissedFindingFormProps> = ({
  files,
  onAdd,
  onCancel,
  onDirtyChange,
  'data-testid': testId,
}) => {
  const {
    register,
    watch,
    handleSubmit,
    setError,
    formState: { errors, isDirty },
  } = useForm<z.infer<typeof missedFindingSchema>>({
    resolver: zodResolver(missedFindingSchema),
    defaultValues: {
      title: '',
      severity: 'medium',
      source: '',
      path: '',
      page: '',
      sheet: '',
      excerpt: '',
    },
  });
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const source = watch('source');
  return (
    <form
      data-testid={testId}
      className={styles.fieldCard}
      onSubmit={handleSubmit((value) => {
        const file = files.find((f) => String(f.fileIndex) === value.source);
        if (!['repo', 'mcp'].includes(value.source) && !file) {
          setError('source', { message: 'Choose a source.' });
          return;
        }
        if (file && file.totalPages > 0 && Number(value.page) > file.totalPages) {
          setError('page', {
            message: `Choose a page from 1 to ${file.totalPages}.`,
          });
          return;
        }
        const citation: HarnessCitation = file
          ? {
              sourceType: 'uploaded-document',
              fileIndex: file.fileIndex,
              fileName: file.fileName,
              ...(value.page && { pageNum: Number(value.page) }),
              ...(value.sheet && { sheetName: value.sheet }),
            }
          : value.source === 'mcp'
            ? { sourceType: 'mcp-reference', mcpServerName: value.path }
            : { sourceType: 'repo-file', repoPath: value.path };
        onAdd({
          title: value.title,
          severity: value.severity,
          citation: { ...citation, verbatimQuote: value.excerpt },
        });
      })}
    >
      <label>
        Missed finding
        <input className={styles.input} data-testid="review-missed-title" {...register('title')} />
      </label>
      <label>
        Severity
        <select
          className={styles.select}
          data-testid="review-missed-severity"
          {...register('severity')}
        >
          {(['critical', 'high', 'medium', 'low'] as const).map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </label>
      <label>
        Evidence source
        <select
          className={styles.select}
          data-testid="review-missed-source"
          {...register('source')}
        >
          <option value="">Choose a source</option>
          {files.map((f) => (
            <option key={f.fileIndex} value={f.fileIndex}>
              {f.fileName}
            </option>
          ))}
          <option value="repo">Repository file</option>
          <option value="mcp">Connected server (MCP)</option>
        </select>
      </label>
      {source === 'repo' || source === 'mcp' ? (
        <label>
          {source === 'repo' ? 'Repository path' : 'Server name'}
          <input className={styles.input} data-testid="review-missed-path" {...register('path')} />
        </label>
      ) : (
        source && (
          <>
            <label>
              Page
              <input
                className={styles.input}
                data-testid="review-missed-page"
                inputMode="numeric"
                {...register('page')}
              />
            </label>
            <label>
              Sheet (if no page)
              <input
                className={styles.input}
                data-testid="review-missed-sheet"
                {...register('sheet')}
              />
            </label>
          </>
        )
      )}
      <label>
        Source passage
        <textarea
          className={styles.textarea}
          data-testid="review-missed-excerpt"
          {...register('excerpt')}
        />
      </label>
      {Object.values(errors).map((error) => (
        <span role="alert" key={error.message}>
          {error.message}
        </span>
      ))}
      <div className={styles.actionGroup}>
        <button type="submit" className={styles.primaryBtn} data-testid="review-missed-save">
          Save missed finding
        </button>
        <button
          type="button"
          className={styles.secondaryBtn}
          data-testid="review-missed-cancel"
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </form>
  );
};
