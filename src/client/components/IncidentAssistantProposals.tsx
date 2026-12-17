import React from 'react';
import type { IncidentAssistantProposal } from '../../shared/types/incidentTriage';
import {
  useIncidentAssistantProposalActions,
  useIncidentAssistantProposals,
} from '../hooks/useIncidentTriage';
import styles from './IncidentAssistantProposals.module.css';

interface IncidentAssistantProposalsProps {
  project: string;
  incidentId: string;
  threadId: string;
  isRunning: boolean;
}

function ProposalChange({ proposal }: { proposal: IncidentAssistantProposal }) {
  const entries = Object.entries(proposal.fields);
  return (
    <>
      {entries.length > 0 && (
        <dl className={styles.fields}>
          {entries.map(([field, value]) => (
            <React.Fragment key={field}>
              <dt>{field}</dt>
              <dd>{value}</dd>
            </React.Fragment>
          ))}
        </dl>
      )}
      {proposal.workNote && <p className={styles.workNote}>{proposal.workNote}</p>}
    </>
  );
}

function AdoTicketDraft({ issue }: { issue: NonNullable<IncidentAssistantProposal['adoIssue']> }) {
  return (
    <>
      <p className={styles.adoTitle}>{issue.title}</p>
      <p className={styles.adoDescription}>{issue.description}</p>
      <p className={styles.adoAssignee}>
        {issue.assignedTo ? `Assigned to ${issue.assignedTo}` : 'Assigned to the project default'}
      </p>
    </>
  );
}

/** Changes Ask AI proposed, each with Confirm and Discard. Nothing changes until Confirm. */
export const IncidentAssistantProposals: React.FC<IncidentAssistantProposalsProps> = ({
  project,
  incidentId,
  threadId,
  isRunning,
}) => {
  const { data: proposals = [] } = useIncidentAssistantProposals(project, threadId, isRunning);
  const actions = useIncidentAssistantProposalActions(project, incidentId, threadId);
  const busy = actions.confirm.isPending || actions.discard.isPending;
  const error = [actions.confirm, actions.discard].find((mutation) => mutation.error)?.error?.message;
  const pendingCount = proposals.filter((proposal) => proposal.status === 'pending').length;

  if (proposals.length === 0) return null;

  return (
    <section
      className={styles.proposals}
      aria-label="Changes to review"
      {...{ 'data-testid': 'incident-assistant-proposals' }}
    >
      <span className={styles.heading}>
        {pendingCount > 0
          ? `${pendingCount} change${pendingCount === 1 ? '' : 's'} to review`
          : 'Changes that could not be applied'}
      </span>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <ol className={styles.list}>
        {proposals.map((proposal) => {
          const testId = `incident-assistant-proposal-${proposal.id}`;
          const isTicket = Boolean(proposal.adoIssue);
          const isCreated = proposal.status === 'applied' && Boolean(proposal.adoWorkItem);
          const isDone = proposal.status === 'applied' || proposal.status === 'discarded';
          return (
            <li key={proposal.id} className={styles.card} {...{ 'data-testid': testId }}>
              <span className={styles.kind}>{isTicket ? 'Azure DevOps ticket' : 'ServiceNow change'}</span>
              {proposal.reason && <p className={styles.reason}>{proposal.reason}</p>}
              {proposal.adoIssue ? <AdoTicketDraft issue={proposal.adoIssue} /> : <ProposalChange proposal={proposal} />}
              {isCreated && proposal.adoWorkItem && (
                <p className={styles.created} {...{ 'data-testid': `${testId}-created` }}>
                  Created work item{' '}
                  <a
                    href={proposal.adoWorkItem.url}
                    target="_blank"
                    rel="noreferrer"
                    {...{ 'data-testid': `${testId}-created-link` }}
                  >
                    #{proposal.adoWorkItem.id}
                  </a>
                </p>
              )}
              {proposal.status === 'failed' && proposal.error && (
                <p className={styles.error} role="alert" {...{ 'data-testid': `${testId}-error` }}>
                  {proposal.error}
                </p>
              )}
              {!isDone && (
                <div className={styles.cardActions}>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    disabled={busy}
                    onClick={() => actions.discard.mutate(proposal.id)}
                    {...{ 'data-testid': `${testId}-discard` }}
                  >
                    {proposal.status === 'failed' ? 'Dismiss' : 'Discard'}
                  </button>
                  <button
                    type="button"
                    className={styles.primaryBtn}
                    disabled={busy || isRunning}
                    onClick={() => actions.confirm.mutate(proposal.id)}
                    {...{ 'data-testid': `${testId}-confirm` }}
                  >
                    {proposal.status === 'failed' ? 'Try again' : isTicket ? 'Create ticket' : 'Confirm'}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
};
