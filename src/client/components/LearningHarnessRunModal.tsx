import React, { useState } from 'react';
import { FileUp, Play, Plus, Trash2, X } from 'lucide-react';
import type { HarnessWorkflowRecord } from '../../shared/types/learningHarness';
import { apiFetch } from '../utils/apiFetch';
import styles from './LearningHarnessPage.module.css';

interface Props {
  project: string;
  workflow: HarnessWorkflowRecord;
  launching?: boolean;
  onClose: () => void;
  onLaunch: (payload: {
    runLabel?: string;
    files?: Array<{ path: string; label?: string; mimeType?: string }>;
    uploadBatchId?: string;
    questions?: string[];
    notes?: string;
  }) => Promise<void>;
}

export const LearningHarnessRunModal: React.FC<Props> = ({
  project,
  workflow,
  launching,
  onClose,
  onLaunch,
}) => {
  const isPlaybookFileMode =
    Boolean(workflow.playbookDefinitionId) && workflow.mode !== 'qa-grounding';
  const [runLabel, setRunLabel] = useState('');
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [questions, setQuestions] = useState<string[]>(['']);
  const [notes, setNotes] = useState('');
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const incoming = Array.from(e.target.files ?? []);
    if (incoming.length > 0) {
      setSelectedFiles((prev) => [...prev, ...incoming]);
    }
  };

  const removeFile = (idx: number) => {
    setSelectedFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    try {
      if (isPlaybookFileMode) {
        if (selectedFiles.length === 0) {
          setError('Attach at least one PDF, DOCX, or XLSX file to run this workflow.');
          return;
        }
        setUploading(true);
        const form = new FormData();
        for (const f of selectedFiles) {
          form.append('files', f);
        }
        const uploaded = await apiFetch<{
          uploadBatchId: string;
          files: Array<{ path: string; label: string; mimeType: string }>;
        }>(`/api/playbooks/intake-files?project=${encodeURIComponent(project)}`, {
          method: 'POST',
          body: form,
        });
        setUploading(false);
        await onLaunch({
          runLabel: runLabel.trim() || undefined,
          uploadBatchId: uploaded.uploadBatchId,
          files: uploaded.files,
        });
        return;
      }

      const cleanedQuestions = questions.map((q) => q.trim()).filter(Boolean);
      await onLaunch({
        runLabel: runLabel.trim() || undefined,
        questions: cleanedQuestions.length > 0 ? cleanedQuestions : undefined,
        notes: notes.trim() || undefined,
      });
    } catch (err) {
      setUploading(false);
      setError(err instanceof Error ? err.message : 'Failed to launch workflow');
    }
  };

  return (
    <div
      className={styles.backdrop}
      role="dialog"
      aria-modal="true"
      aria-label={`Run ${workflow.name}`}
      data-testid="learning-harness-run-modal"
    >
      <form
        className={styles.modal}
        onSubmit={handleSubmit}
        data-testid="learning-harness-run-form"
      >
        <div className={styles.modalHeader}>
          <div>
            <div className={styles.eyebrow}>Launch Harness Workflow</div>
            <h2 className={styles.sectionTitle}>{workflow.name}</h2>
          </div>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={onClose}
            data-testid="run-modal-close-btn"
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        {error && <div className={styles.errorBox}>{error}</div>}

        <div className={styles.fieldGroup}>
          <label className={styles.fieldGroupLabel} htmlFor="harness-run-label">
            Session / solicitation / case label (optional)
          </label>
          <input
            id="harness-run-label"
            className={styles.input}
            value={runLabel}
            onChange={(e) => setRunLabel(e.target.value)}
            placeholder="e.g. LA County DPH RFP-2026-014 or Q4 Security Questionnaire"
            data-testid="run-modal-label-input"
          />
        </div>

        {isPlaybookFileMode ? (
          <div className={styles.fieldGroup}>
            <label className={styles.fieldGroupLabel} htmlFor="harness-run-files">
              <FileUp size={14} /> Upload source documents (PDF, DOCX, XLSX, CSV, MD, TXT)
            </label>
            <input
              id="harness-run-files"
              type="file"
              multiple
              accept=".pdf,.docx,.xlsx,.xls,.csv,.txt,.md,.json"
              onChange={handleFileChange}
              className={styles.input}
              data-testid="run-modal-file-input"
            />
            {selectedFiles.length > 0 && (
              <div className={styles.section}>
                {selectedFiles.map((file, idx) => (
                  <div key={`${file.name}-${idx}`} className={styles.fieldCard}>
                    <div className={styles.fieldTop}>
                      <span>
                        <strong>{file.name}</strong> ({Math.max(1, Math.round(file.size / 1024))} KB)
                      </span>
                      <button
                        type="button"
                        className={styles.dangerBtn}
                        onClick={() => removeFile(idx)}
                        data-testid={`run-modal-remove-file-${idx}`}
                      >
                        <Trash2 size={13} /> Remove
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            <div className={styles.fieldGroup}>
              <div className={styles.sectionHeader}>
                <span className={styles.fieldGroupLabel}>
                  Questions or prompts to ground against reference docs &amp; MCP
                </span>
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  onClick={() => setQuestions((prev) => [...prev, ''])}
                  data-testid="run-modal-add-question-btn"
                >
                  <Plus size={14} /> Add Question
                </button>
              </div>
              {questions.map((q, idx) => (
                <div key={idx} className={styles.actionGroup}>
                  <input
                    className={styles.input}
                    value={q}
                    onChange={(e) =>
                      setQuestions((prev) => prev.map((item, i) => (i === idx ? e.target.value : item)))
                    }
                    placeholder={`Question ${idx + 1}...`}
                    data-testid={`run-modal-question-${idx}`}
                  />
                  {questions.length > 1 && (
                    <button
                      type="button"
                      className={styles.dangerBtn}
                      onClick={() => setQuestions((prev) => prev.filter((_, i) => i !== idx))}
                      data-testid={`run-modal-remove-question-${idx}`}
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              ))}
            </div>

            <div className={styles.fieldGroup}>
              <label className={styles.fieldGroupLabel} htmlFor="harness-run-notes">
                Context notes (optional)
              </label>
              <textarea
                id="harness-run-notes"
                className={styles.textarea}
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional customer, policy, or ticket context for this training session..."
                data-testid="run-modal-notes-input"
              />
            </div>
          </>
        )}

        <div className={styles.cardFooter}>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={onClose}
            data-testid="run-modal-cancel-btn"
          >
            Cancel
          </button>
          <button
            type="submit"
            className={styles.primaryBtn}
            disabled={uploading || launching}
            data-testid="run-modal-submit-btn"
          >
            <Play size={14} />{' '}
            {uploading ? 'Uploading files...' : launching ? 'Starting...' : 'Run Workflow'}
          </button>
        </div>
      </form>
    </div>
  );
};
