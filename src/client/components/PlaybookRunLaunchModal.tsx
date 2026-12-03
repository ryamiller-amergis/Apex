/**
 * Manual run launch dialog for Playbooks containing an `ingest-documents` step.
 * Uploads 1–10 source files to `/api/playbooks/intake-files`, then starts the run with
 * `runInput: { files, solicitationId? }` so `${input.files}` binds directly into ingestion.
 */
import React, { useEffect, useRef, useState } from 'react';
import { FileText, Play, Upload, X } from 'lucide-react';
import { useUploadPlaybookIntakeFiles } from '../hooks/usePlaybookRuns';
import styles from './PlaybookRunLaunchModal.module.css';

const ACCEPTED_EXTENSIONS = ['.pdf', '.docx', '.xlsx', '.txt', '.md', '.csv', '.json'];
const ACCEPT_ATTR = ACCEPTED_EXTENSIONS.join(',');
const MAX_FILES = 10;

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function hasAllowedExtension(name: string): boolean {
  const lower = name.toLowerCase();
  return ACCEPTED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export interface PlaybookRunLaunchModalProps {
  project: string;
  playbookName: string;
  starting: boolean;
  onStartRun: (runInput: Record<string, unknown>) => Promise<void>;
  onClose: () => void;
}

export const PlaybookRunLaunchModal: React.FC<PlaybookRunLaunchModalProps> = ({
  project,
  playbookName,
  starting,
  onStartRun,
  onClose,
}) => {
  const upload = useUploadPlaybookIntakeFiles(project);
  const inputRef = useRef<HTMLInputElement>(null);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [solicitationId, setSolicitationId] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const busy = upload.isPending || starting;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  const appendFiles = (incoming: FileList | File[]) => {
    const list = Array.from(incoming);
    if (list.length === 0) return;

    const unsupported = list.find((file) => !hasAllowedExtension(file.name));
    if (unsupported) {
      setError(`Unsupported file type "${unsupported.name}". Allowed: ${ACCEPTED_EXTENSIONS.join(', ')}.`);
      return;
    }

    setError(null);
    setSelectedFiles((current) => {
      const merged = [...current];
      for (const file of list) {
        const duplicate = merged.some(
          (existing) => existing.name === file.name && existing.size === file.size,
        );
        if (!duplicate) merged.push(file);
      }
      if (merged.length > MAX_FILES) {
        setError(`Upload at most ${MAX_FILES} files per run.`);
        return merged.slice(0, MAX_FILES);
      }
      return merged;
    });
  };

  const removeFile = (index: number) => {
    setSelectedFiles((current) => current.filter((_, i) => i !== index));
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (selectedFiles.length === 0) {
      setError('Add at least one solicitation or source document to start this run.');
      return;
    }
    setError(null);
    try {
      const staged = await upload.mutateAsync(selectedFiles);
      const trimmedId = solicitationId.trim();
      await onStartRun({
        files: staged.files.map((file) => ({
          path: file.path,
          label: file.label,
          mimeType: file.mimeType,
        })),
        uploadBatchId: staged.uploadBatchId,
        ...(trimmedId ? { solicitationId: trimmedId } : {}),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not upload files or start the run.');
    }
  };

  return (
    <div
      className={styles.backdrop}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <section
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="playbook-launch-modal-title"
        {...{ 'data-testid': 'playbook-run-launch-modal' }}
      >
        <header className={styles.header}>
          <div>
            <h2 id="playbook-launch-modal-title" className={styles.title}>
              Run {playbookName}
            </h2>
            <p className={styles.subtitle}>
              Upload the solicitation or source documents for this run. They are passed into the
              document ingestion step as <code>{'${input.files}'}</code>.
            </p>
          </div>
          <button
            type="button"
            className={styles.closeButton}
            disabled={busy}
            aria-label="Close launch dialog"
            onClick={onClose}
            {...{ 'data-testid': 'playbook-launch-close' }}
          >
            <X size={16} aria-hidden />
          </button>
        </header>

        <form
          onSubmit={(event) => void handleSubmit(event)}
          {...{ 'data-testid': 'playbook-launch-form' }}
        >
          <div className={styles.field}>
            <label htmlFor="playbook-launch-solicitation-id" className={styles.label}>
              Solicitation or run label (optional)
            </label>
            <input
              id="playbook-launch-solicitation-id"
              className={styles.input}
              placeholder="For example: DPH-RFP-2026-005"
              value={solicitationId}
              disabled={busy}
              onChange={(event) => setSolicitationId(event.target.value)}
              {...{ 'data-testid': 'playbook-launch-solicitation-id' }}
            />
            <span className={styles.hint}>
              Available to later steps and exported file names as <code>{'${input.solicitationId}'}</code>.
            </span>
          </div>

          <div className={styles.field} style={{ marginTop: '0.85rem' }}>
            <span className={styles.label}>Source documents</span>
            <div
              role="button"
              tabIndex={0}
              className={`${styles.dropzone} ${dragActive ? styles.dropzoneActive : ''}`}
              onClick={() => inputRef.current?.click()}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  inputRef.current?.click();
                }
              }}
              onDragOver={(event) => {
                event.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragActive(false);
                appendFiles(event.dataTransfer.files);
              }}
              {...{ 'data-testid': 'playbook-launch-dropzone' }}
            >
              <Upload size={20} aria-hidden />
              <span className={styles.dropzoneTitle}>
                Drop files here or click to browse
              </span>
              <span className={styles.dropzoneMeta}>
                PDF, Word (.docx), Excel (.xlsx), TXT, MD, CSV, JSON · up to {MAX_FILES} files (50 MB each)
              </span>
            </div>
            <input
              ref={inputRef}
              type="file"
              multiple
              accept={ACCEPT_ATTR}
              className={styles.hiddenInput}
              disabled={busy}
              onChange={(event) => {
                if (event.target.files) appendFiles(event.target.files);
                event.target.value = '';
              }}
              {...{ 'data-testid': 'playbook-launch-file-input' }}
            />
          </div>

          {selectedFiles.length > 0 ? (
            <ul
              className={styles.fileList}
              aria-label="Selected files"
              style={{ marginTop: '0.75rem' }}
              {...{ 'data-testid': 'playbook-launch-file-list' }}
            >
              {selectedFiles.map((file, index) => (
                <li key={`${file.name}-${file.size}`} className={styles.fileRow}>
                  <span className={styles.fileInfo}>
                    <FileText size={14} aria-hidden />
                    <span className={styles.fileName}>{file.name}</span>
                    <span className={styles.fileSize}>{formatFileSize(file.size)}</span>
                  </span>
                  <button
                    type="button"
                    className={styles.removeButton}
                    disabled={busy}
                    aria-label={`Remove ${file.name}`}
                    onClick={() => removeFile(index)}
                    {...{ 'data-testid': `playbook-launch-remove-${index}` }}
                  >
                    <X size={14} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          {error ? (
            <p className={styles.error} role="alert" style={{ marginTop: '0.75rem' }} {...{ 'data-testid': 'playbook-launch-error' }}>
              {error}
            </p>
          ) : null}

          <div className={styles.actions} style={{ marginTop: '0.9rem' }}>
            <button
              type="button"
              className={styles.secondaryButton}
              disabled={busy}
              onClick={onClose}
              {...{ 'data-testid': 'playbook-launch-cancel' }}
            >
              Cancel
            </button>
            <button
              type="submit"
              className={styles.primaryButton}
              disabled={busy || selectedFiles.length === 0}
              {...{ 'data-testid': 'playbook-launch-submit' }}
            >
              <Play size={14} aria-hidden />
              {upload.isPending
                ? 'Uploading…'
                : starting
                  ? 'Starting…'
                  : `Upload & Start (${selectedFiles.length})`}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
};

export default PlaybookRunLaunchModal;
