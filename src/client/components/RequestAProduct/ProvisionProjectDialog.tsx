import React, { useEffect, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { adoProjectNameError } from '../../../shared/utils/adoProjectName';
import { ProductRequestApiError } from '../../hooks/useProductRequests';
import { useProvisioningPreview, useStartProvisioning } from '../../hooks/useProductRequestAdmin';
import styles from './RequestAProduct.module.css';

const nameSchema = z.object({
  projectName: z.string().superRefine((value, ctx) => {
    const problem = adoProjectNameError(value);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  }),
});
type NameValues = z.infer<typeof nameSchema>;

const ROLE_LABELS: Record<string, string> = { requester: 'Requester', 'platform-admin': 'Platform Admin' };
const UNRESOLVED_TEXT: Record<string, string> = {
  'no-email': 'No email address is on record.',
  'not-in-organization': 'Not a user in this Azure DevOps organization. Nobody is invited.',
};

function errorText(error: unknown): string {
  if (error instanceof ProductRequestApiError) {
    const names = error.body.names?.length ? ` ${error.body.names.join(', ')}` : '';
    return `${error.body.error ?? 'Project creation could not start.'}${names}`;
  }
  return 'Project creation could not start. Try again.';
}

/**
 * Confirm the organization, name, private visibility, and members before anything is created
 * in Azure DevOps (ADO-02). Members who cannot be matched block confirmation.
 */
export const ProvisionProjectDialog: React.FC<{ requestId: string; onClose: () => void; 'data-testid'?: string }> = ({ requestId, onClose, 'data-testid': testId }) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const preview = useProvisioningPreview(requestId, true);
  const start = useStartProvisioning(requestId);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const { register, handleSubmit, reset, formState: { errors } } = useForm<NameValues>({
    resolver: zodResolver(nameSchema),
    defaultValues: { projectName: '' },
  });
  const { ref: registerNameRef, ...nameField } = register('projectName');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (typeof dialog.showModal === 'function' && !dialog.open) dialog.showModal();
    else dialog.setAttribute('open', '');
  }, []);

  // The loading state's Close button unmounts here, so move focus into the form. reset() drops
  // react-hook-form's field refs, so setFocus would find nothing; focus the element directly.
  useEffect(() => {
    if (!preview.data) return;
    reset({ projectName: preview.data.projectName });
    nameInputRef.current?.focus();
  }, [preview.data, reset]);

  const members = preview.data?.members ?? [];
  const unresolved = members.filter((m) => m.status === 'unresolved');

  const confirm = handleSubmit(async ({ projectName }) => {
    if (!preview.data) return;
    try {
      await start.mutateAsync({ proposalVersionId: preview.data.proposalVersionId, projectName });
      onClose();
    } catch {
      // The error is shown from the mutation state.
    }
  });

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby="provision-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      data-testid={testId ?? 'provision-project-dialog'}
    >
      <h2 id="provision-dialog-title" className={styles.heading}>Create Azure DevOps project</h2>
      {preview.isPending && <p role="status" className={styles.hint}>Checking organization and members…</p>}
      {preview.isError && <p role="alert" className={styles.error}>{errorText(preview.error)}</p>}
      {preview.data && (
        <form className={styles.form} noValidate onSubmit={confirm} data-testid="provision-project-form">
          <dl className={styles.summaryGrid}>
            <dt>Organization</dt>
            <dd data-testid="provision-organization">{preview.data.organization}</dd>
            <dt>Visibility</dt>
            <dd data-testid="provision-visibility">Private</dd>
          </dl>
          <div className={styles.field}>
            <label htmlFor="provision-project-name">Project name</label>
            <input
              id="provision-project-name"
              aria-invalid={Boolean(errors.projectName)}
              data-testid="provision-project-name-input"
              {...nameField}
              ref={(element) => {
                registerNameRef(element);
                nameInputRef.current = element;
              }}
            />
            {errors.projectName && <p role="alert" className={styles.error}>{errors.projectName.message}</p>}
          </div>
          <h3 className={styles.subheading}>Members</h3>
          <p className={styles.hint}>Each member gets the organization&apos;s standard project role. Nobody gets admin rights from this step.</p>
          <ul className={styles.fileList} data-testid="provision-members">
            {members.map((member) => (
              <li key={`${member.email ?? member.displayName}-${member.roles.join()}`} className={styles.fileItem} data-testid="provision-member">
                <span>
                  {member.displayName}
                  {member.email && member.email !== member.displayName ? ` (${member.email})` : ''}
                  <span className={styles.hint}> {member.roles.map((r) => ROLE_LABELS[r] ?? r).join(', ')}</span>
                </span>
                {member.status === 'unresolved' && (
                  <span className={styles.error} data-testid="provision-member-unresolved">{UNRESOLVED_TEXT[member.reason ?? ''] ?? 'Could not be matched.'}</span>
                )}
              </li>
            ))}
          </ul>
          {unresolved.length > 0 && (
            <p role="alert" className={styles.error}>
              Fix the unmatched members before creating the project. Apex does not add or invite people outside the organization.
            </p>
          )}
          {start.isError && <p role="alert" className={styles.error} data-testid="provision-start-error">{errorText(start.error)}</p>}
          <div className={styles.actions}>
            <button type="button" className={styles.ghostButton} onClick={onClose} disabled={start.isPending} data-testid="provision-cancel-btn">Cancel</button>
            <button
              type="submit"
              className={styles.primaryButton}
              disabled={start.isPending || unresolved.length > 0}
              data-testid="provision-confirm"
            >
              Create private project
            </button>
          </div>
        </form>
      )}
      {!preview.data && (
        <div className={styles.actions}>
          <button type="button" className={styles.ghostButton} onClick={onClose} data-testid="provision-close-btn">Close</button>
        </div>
      )}
    </dialog>
  );
};
