/**
 * Per-item confidence & Accept / Edit / Reject / Missing Context review table for Playbook
 * approval gates. Collects item dispositions locally and passes them atomically when the
 * reviewer clicks Approve or Reject on the gate card.
 */
import React, { useMemo } from 'react';
import { Check, CheckCheck, FileQuestion, Pencil, X } from 'lucide-react';
import {
  PLAYBOOK_GATE_ITEM_REASON_CODES,
  type PlaybookGateItemConfidence,
  type PlaybookGateItemDecisionInput,
  type PlaybookGateItemReviewRecord,
} from '../../shared/types/playbook';
import styles from './PlaybookGateItemReviewList.module.css';

export interface GateItemDraft {
  disposition: 'pending' | 'accepted' | 'edited' | 'rejected' | 'missing_context';
  editedText: string;
  reasonCode: string | null;
  reasonNote: string;
}

export type GateItemDraftMap = Record<string, GateItemDraft>;

const CONFIDENCE_LABELS: Record<PlaybookGateItemConfidence, string> = {
  high: 'High confidence',
  medium: 'Medium confidence',
  low: 'Low confidence',
  needs_input: 'Needs input',
};

function formatDisplayValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value, null, 2);
}

export function buildInitialItemDrafts(
  items: readonly PlaybookGateItemReviewRecord[],
): GateItemDraftMap {
  const map: GateItemDraftMap = {};
  for (const item of items) {
    map[item.itemKey] = {
      disposition: item.disposition,
      editedText: formatDisplayValue(
        item.disposition === 'edited' && item.editedValue !== null
          ? item.editedValue
          : item.originalValue,
      ),
      reasonCode: item.reasonCode ?? null,
      reasonNote: item.reasonNote ?? '',
    };
  }
  return map;
}

export function collectItemDecisions(
  items: readonly PlaybookGateItemReviewRecord[],
  drafts: GateItemDraftMap,
): PlaybookGateItemDecisionInput[] {
  const out: PlaybookGateItemDecisionInput[] = [];
  for (const item of items) {
    const draft = drafts[item.itemKey];
    if (!draft || draft.disposition === 'pending') continue;
    out.push({
      itemKey: item.itemKey,
      disposition: draft.disposition,
      ...(draft.disposition === 'edited' ? { editedValue: draft.editedText } : {}),
      ...(draft.reasonCode ? { reasonCode: draft.reasonCode } : {}),
      ...(draft.reasonNote.trim() ? { reasonNote: draft.reasonNote.trim() } : {}),
    });
  }
  return out;
}

export interface PlaybookGateItemReviewListProps {
  items: readonly PlaybookGateItemReviewRecord[];
  drafts: GateItemDraftMap;
  disabled: boolean;
  onChange: (next: GateItemDraftMap) => void;
  'data-testid'?: string;
}

export const PlaybookGateItemReviewList: React.FC<PlaybookGateItemReviewListProps> = ({
  items,
  drafts,
  disabled,
  onChange,
  'data-testid': testId = 'playbook-gate-item-review-list',
}) => {
  const grouped = useMemo(() => {
    const byCategory = new Map<string, PlaybookGateItemReviewRecord[]>();
    for (const item of items) {
      const key = item.category || 'general';
      const bucket = byCategory.get(key) ?? [];
      bucket.push(item);
      byCategory.set(key, bucket);
    }
    return [...byCategory.entries()];
  }, [items]);

  const stats = useMemo(() => {
    let decided = 0;
    let highPending = 0;
    for (const item of items) {
      const draft = drafts[item.itemKey];
      const disp = draft?.disposition ?? item.disposition;
      if (disp !== 'pending') decided += 1;
      if (disp === 'pending' && item.confidence === 'high') highPending += 1;
    }
    return { decided, highPending };
  }, [items, drafts]);

  const updateItem = (itemKey: string, patch: Partial<GateItemDraft>) => {
    const existing = drafts[itemKey] ?? {
      disposition: 'pending' as const,
      editedText: '',
      reasonCode: null,
      reasonNote: '',
    };
    onChange({
      ...drafts,
      [itemKey]: { ...existing, ...patch },
    });
  };

  const acceptAllHighConfidence = () => {
    const next: GateItemDraftMap = { ...drafts };
    for (const item of items) {
      const current = next[item.itemKey];
      if (item.confidence === 'high' && (!current || current.disposition === 'pending')) {
        next[item.itemKey] = {
          disposition: 'accepted',
          editedText: current?.editedText ?? formatDisplayValue(item.originalValue),
          reasonCode: null,
          reasonNote: '',
        };
      }
    }
    onChange(next);
  };

  return (
    <div className={styles.container} data-testid={testId}>
      <div className={styles.toolbar}>
        <span className={styles.summary} {...{ 'data-testid': 'playbook-gate-item-review-summary' }}>
          {stats.decided} of {items.length} items reviewed
        </span>
        <button
          type="button"
          className={styles.bulkButton}
          disabled={disabled || stats.highPending === 0}
          onClick={acceptAllHighConfidence}
          {...{ 'data-testid': 'playbook-gate-accept-high' }}
        >
          <CheckCheck size={13} aria-hidden />
          Accept all high-confidence ({stats.highPending})
        </button>
      </div>

      {grouped.map(([category, groupItems]) => (
        <section key={category} className={styles.group}>
          <h4 className={styles.groupTitle}>{category}</h4>
          <ul className={styles.list}>
            {groupItems.map((item) => {
              const draft = drafts[item.itemKey] ?? {
                disposition: item.disposition,
                editedText: formatDisplayValue(item.originalValue),
                reasonCode: item.reasonCode ?? null,
                reasonNote: item.reasonNote ?? '',
              };
              const needsReason =
                draft.disposition === 'edited'
                || draft.disposition === 'rejected'
                || draft.disposition === 'missing_context';

              return (
                <li
                  key={item.itemKey}
                  className={styles.item}
                  data-disposition={draft.disposition}
                  {...{ 'data-testid': `playbook-gate-item-${item.itemKey}` }}
                >
                  <div className={styles.itemHeader}>
                    <span className={styles.itemLabel}>{item.label}</span>
                    <div className={styles.badges}>
                      <span
                        className={styles.confidence}
                        data-level={item.confidence}
                        {...{ 'data-testid': `playbook-gate-item-confidence-${item.itemKey}` }}
                      >
                        {CONFIDENCE_LABELS[item.confidence]}
                      </span>
                      {item.sourceCitation ? (
                        <span
                          className={styles.citation}
                          {...{ 'data-testid': `playbook-gate-item-citation-${item.itemKey}` }}
                        >
                          {item.sourceCitation}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {draft.disposition === 'edited' ? (
                    <textarea
                      className={styles.editArea}
                      rows={3}
                      aria-label={`Edit ${item.label}`}
                      value={draft.editedText}
                      disabled={disabled}
                      onChange={(event) => updateItem(item.itemKey, { editedText: event.target.value })}
                      {...{ 'data-testid': `playbook-gate-item-edit-input-${item.itemKey}` }}
                    />
                  ) : (
                    <p className={styles.valueText}>{formatDisplayValue(item.originalValue)}</p>
                  )}

                  <div className={styles.actions} role="group" aria-label={`Review actions for ${item.label}`}>
                    <button
                      type="button"
                      className={styles.actionBtn}
                      data-kind="accepted"
                      aria-pressed={draft.disposition === 'accepted'}
                      disabled={disabled}
                      onClick={() => updateItem(item.itemKey, { disposition: 'accepted', reasonCode: null, reasonNote: '' })}
                      {...{ 'data-testid': `playbook-gate-item-accept-${item.itemKey}` }}
                    >
                      <Check size={12} aria-hidden /> Accept
                    </button>
                    <button
                      type="button"
                      className={styles.actionBtn}
                      data-kind="edited"
                      aria-pressed={draft.disposition === 'edited'}
                      disabled={disabled}
                      onClick={() =>
                        updateItem(item.itemKey, {
                          disposition: 'edited',
                          editedText: draft.editedText || formatDisplayValue(item.originalValue),
                        })
                      }
                      {...{ 'data-testid': `playbook-gate-item-edit-${item.itemKey}` }}
                    >
                      <Pencil size={12} aria-hidden /> Edit
                    </button>
                    <button
                      type="button"
                      className={styles.actionBtn}
                      data-kind="rejected"
                      aria-pressed={draft.disposition === 'rejected'}
                      disabled={disabled}
                      onClick={() => updateItem(item.itemKey, { disposition: 'rejected' })}
                      {...{ 'data-testid': `playbook-gate-item-reject-${item.itemKey}` }}
                    >
                      <X size={12} aria-hidden /> Reject
                    </button>
                    <button
                      type="button"
                      className={styles.actionBtn}
                      data-kind="missing_context"
                      aria-pressed={draft.disposition === 'missing_context'}
                      disabled={disabled}
                      onClick={() =>
                        updateItem(item.itemKey, {
                          disposition: 'missing_context',
                          reasonCode: draft.reasonCode ?? 'missing_company_doc',
                        })
                      }
                      {...{ 'data-testid': `playbook-gate-item-missing-${item.itemKey}` }}
                    >
                      <FileQuestion size={12} aria-hidden /> Missing context
                    </button>
                  </div>

                  {needsReason ? (
                    <div className={styles.reasonBlock}>
                      <div className={styles.reasonChips} role="group" aria-label={`Reason for ${item.label}`}>
                        {PLAYBOOK_GATE_ITEM_REASON_CODES.map((reason) => (
                          <button
                            key={reason.code}
                            type="button"
                            className={styles.reasonChip}
                            aria-pressed={draft.reasonCode === reason.code}
                            disabled={disabled}
                            onClick={() =>
                              updateItem(item.itemKey, {
                                reasonCode: draft.reasonCode === reason.code ? null : reason.code,
                              })
                            }
                            {...{ 'data-testid': `playbook-gate-item-reason-${item.itemKey}-${reason.code}` }}
                          >
                            {reason.label}
                          </button>
                        ))}
                      </div>
                      <input
                        className={styles.reasonNote}
                        placeholder="Optional note for Skill Learning (e.g. exact clause or missing doc)"
                        value={draft.reasonNote}
                        disabled={disabled}
                        onChange={(event) => updateItem(item.itemKey, { reasonNote: event.target.value })}
                        {...{ 'data-testid': `playbook-gate-item-note-${item.itemKey}` }}
                      />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
};

export default PlaybookGateItemReviewList;
