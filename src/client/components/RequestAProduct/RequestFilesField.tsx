import React, { useState } from 'react';
import {
  useRemoveProductRequestAttachment,
  useUploadProductRequestFiles,
  type ProductRequestAttachment,
  type RejectedUpload,
} from '../../hooks/useProductRequests';
import styles from './RequestAProduct.module.css';

const REASON_TEXT: Record<string, string> = {
  'unsupported-type': 'This file type is not allowed.',
  empty: 'The file is empty.',
  'too-large': 'The file is over the 10 MB limit.',
  'content-mismatch': 'The file content does not match its extension.',
  'too-many-files': 'Too many files. The limit is 10 per request.',
  'total-too-large': 'The files are over the 50 MB total limit.',
};

export interface RequestFilesFieldProps {
  requestId: string;
  attachments: ProductRequestAttachment[];
  regulated: boolean;
  'data-testid'?: string;
}

export const RequestFilesField: React.FC<RequestFilesFieldProps> = ({
  requestId,
  attachments,
  regulated,
  'data-testid': testId,
}) => {
  const [rejected, setRejected] = useState<RejectedUpload[]>([]);
  const upload = useUploadProductRequestFiles(requestId);
  const remove = useRemoveProductRequestAttachment(requestId);

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (picked.length === 0) return;
    setRejected([]);
    upload.mutate(picked, {
      onSuccess: (result) => setRejected(result.rejected),
    });
  };

  return (
    <fieldset className={styles.fieldset} data-testid={testId ?? 'request-files-field'}>
      <legend className={styles.legend}>Attachments (optional)</legend>
      <p className={styles.hint}>Up to 10 files, 10 MB each, 50 MB in total.</p>
      <div id={`request-files-help-${requestId}`} className={styles.uploadHelp}>
        {regulated ? (
          <>
            <strong>Manual review only</strong>
            <p>AI cannot review regulated requests or their attachments.</p>
            <p>Accepted formats: PDF, DOCX, TXT, MD, CSV, XLSX, PPTX, PNG and JPG (JPEG).</p>
          </>
        ) : (
          <>
            <p><strong>Eligible for AI review:</strong> PDF, DOCX, TXT, MD, CSV and XLSX with readable text.</p>
            <p>For Excel, Apex reads visible rows and columns on visible sheets. It does not recalculate formulas.</p>
            <p><strong>Human review only:</strong> PPTX, PNG and JPG (JPEG).</p>
            <p>A Platform Admin must approve file text before AI can use it. Regulated requests always get manual review.</p>
          </>
        )}
      </div>
      <label htmlFor={`request-files-${requestId}`} className={styles.fileLabel}>
        Add files
      </label>
      <input
        id={`request-files-${requestId}`}
        type="file"
        accept=".pdf,.docx,.txt,.md,.csv,.xlsx,.pptx,.png,.jpg,.jpeg"
        aria-describedby={`request-files-help-${requestId}`}
        multiple
        className={styles.fileInput}
        onChange={handleChange}
        disabled={upload.isPending}
        data-testid="request-files-input"
      />
      {upload.isPending && <p className={styles.hint} role="status">Uploading…</p>}
      {upload.isError && (
        <p className={styles.error} role="alert">
          {upload.error.message}
        </p>
      )}
      {rejected.length > 0 && (
        <ul className={styles.rejectedList} aria-label="Files that were not added" data-testid="request-files-rejected">
          {rejected.map((item, index) => (
            <li key={`${item.fileName}-${index}`} className={styles.error}>
              {item.fileName}: {REASON_TEXT[item.reason] ?? 'This file could not be added.'}
            </li>
          ))}
        </ul>
      )}
      {attachments.length > 0 && (
        <ul className={styles.fileList} data-testid="request-files-list">
          {attachments.map((file) => (
            <li key={file.id} className={styles.fileItem}>
              <span>{file.fileName}</span>
              <button
                type="button"
                className={styles.ghostButton}
                onClick={() => remove.mutate(file.id)}
                disabled={remove.isPending}
                data-testid={`request-files-remove-${file.id}`}
              >
                Remove {file.fileName}
              </button>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
};
