import React, { useEffect, useState } from 'react';
import { adoProjectNameError } from '../../../shared/utils/adoProjectName';
import type { ProvisioningView } from '../../hooks/useProductRequestAdmin';
import styles from './RequestAProduct.module.css';

/** Matches the server: an in-flight step this old is resumed by retry. */
const STALE_IN_FLIGHT_MS = 5 * 60_000;
const STALE_CHECK_INTERVAL_MS = 30_000;

const STEPS = [
  { key: 'creating_project', label: 'Create project' },
  { key: 'adding_members', label: 'Add members' },
  { key: 'complete', label: 'Complete' },
] as const;

const ERROR_TEXT: Record<string, string> = {
  'name-collision': 'Another project already uses this name. Nobody was added to it. Choose a new name and retry.',
  'create-failed': 'Azure DevOps did not create the project. Retry to try again.',
  'membership-failed': 'The project exists, but some members could not be added. Retry adds only those members.',
  'ado-auth': 'Azure DevOps refused the request. Check the provisioning token and its scopes, then retry.',
  'reconcile-failed': 'The project could not be confirmed. Check the result again.',
};

type StepState = 'done' | 'current' | 'failed' | 'todo';

function stepStates(operation: ProvisioningView): StepState[] {
  const membersFailed = operation.status === 'failed' && operation.lastErrorCategory === 'membership-failed';
  switch (operation.status) {
    case 'complete':
      return ['done', 'done', 'done'];
    case 'adding_members':
      return ['done', 'current', 'todo'];
    case 'creating_project':
      return ['current', 'todo', 'todo'];
    case 'creation_unknown':
      return ['failed', 'todo', 'todo'];
    case 'failed':
      return membersFailed ? ['done', 'failed', 'todo'] : ['failed', 'todo', 'todo'];
  }
}

const STATE_TEXT: Record<StepState, string> = { done: 'Done', current: 'In progress', failed: 'Failed', todo: 'Not started' };

/** Progress of the Azure DevOps project. Success shows only after every member is confirmed (ADO-03). */
export const ProvisionStatus: React.FC<{
  operation: ProvisioningView;
  pending: boolean;
  onRetry: (projectName?: string) => void;
  onReconcile: () => void;
  now?: number;
}> = ({ operation, pending, onRetry, onReconcile, now }) => {
  const [newName, setNewName] = useState(operation.projectName ?? '');
  const [clock, setClock] = useState(() => Date.now());
  const states = stepStates(operation);
  const inFlight = operation.status === 'creating_project' || operation.status === 'adding_members';

  useEffect(() => {
    if (!inFlight || now !== undefined) return undefined;
    const timer = window.setInterval(() => setClock(Date.now()), STALE_CHECK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [inFlight, now]);

  const stale = inFlight && (now ?? clock) - new Date(operation.updatedAt).getTime() >= STALE_IN_FLIGHT_MS;
  const nameCollision = operation.status === 'failed' && operation.lastErrorCategory === 'name-collision';
  const nameProblem = nameCollision ? adoProjectNameError(newName) : null;
  const failedMembers = operation.membership.filter((m) => m.state === 'failed');

  return (
    <section className={styles.panel} aria-labelledby="provision-status-heading" data-testid="provision-status">
      <h3 id="provision-status-heading" className={styles.heading}>Azure DevOps project</h3>
      <p className={styles.hint}>
        {operation.projectName} in {operation.organization}
      </p>
      <ol className={styles.steps} aria-label="Project creation progress">
        {STEPS.map((step, index) => (
          <li key={step.key} className={styles[`step_${states[index]}`]} data-testid={`provision-step-${step.key}`} data-state={states[index]}>
            {step.label}: {STATE_TEXT[states[index]]}
          </li>
        ))}
      </ol>

      {operation.membership.length > 0 && (
        <ul className={styles.fileList} data-testid="provision-membership">
          {operation.membership.map((member) => (
            <li key={member.email} className={styles.fileItem}>
              <span>{member.displayName}</span>
              <span className={member.state === 'failed' ? styles.error : styles.hint} data-testid="provision-membership-state">
                {member.state === 'confirmed' ? 'Added' : member.state === 'failed' ? 'Not added' : 'Waiting'}
              </span>
            </li>
          ))}
        </ul>
      )}

      {operation.status === 'complete' && operation.adoProjectUrl && (
        <p className={styles.notice} role="status" data-testid="provision-complete">
          The project is ready and every member was added.{' '}
          <a href={operation.adoProjectUrl} target="_blank" rel="noreferrer" data-testid="provision-open-project-link">Open the project</a>
        </p>
      )}

      {operation.status === 'failed' && (
        <div role="alert" className={styles.error} data-testid="provision-failure">
          <p>{ERROR_TEXT[operation.lastErrorCategory ?? ''] ?? 'Project creation stopped. Retry to continue.'}</p>
          {failedMembers.length > 0 && <p>Not added: {failedMembers.map((m) => m.displayName).join(', ')}</p>}
        </div>
      )}

      {nameCollision && (
        <div className={styles.field}>
          <label htmlFor="provision-retry-name">New project name</label>
          <input id="provision-retry-name" value={newName} onChange={(e) => setNewName(e.target.value)} aria-invalid={Boolean(nameProblem)} data-testid="provision-retry-name-input" />
          {nameProblem && <p className={styles.error}>{nameProblem}</p>}
        </div>
      )}

      {operation.status === 'creation_unknown' && (
        <p role="alert" className={styles.error} data-testid="provision-unknown">
          Apex could not confirm whether Azure DevOps created the project. Check the result before trying again.
        </p>
      )}

      {stale && (
        <p className={styles.hint} data-testid="provision-stale">This step has not moved for several minutes. You can resume it.</p>
      )}

      <div className={styles.actions}>
        {operation.status === 'failed' && (
          <button
            type="button"
            className={styles.primaryButton}
            disabled={pending || Boolean(nameProblem)}
            onClick={() => onRetry(nameCollision ? newName : undefined)}
            data-testid="provision-retry"
          >
            Retry
          </button>
        )}
        {stale && (
          <button type="button" className={styles.primaryButton} disabled={pending} onClick={() => onRetry()} data-testid="provision-resume">
            Resume
          </button>
        )}
        {operation.status === 'creation_unknown' && (
          <button type="button" className={styles.primaryButton} disabled={pending} onClick={onReconcile} data-testid="provision-reconcile">
            Check the result
          </button>
        )}
      </div>
    </section>
  );
};
