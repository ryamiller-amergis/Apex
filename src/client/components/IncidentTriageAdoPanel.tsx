import React, { useEffect, useRef, useState } from 'react';
import type { IncidentTriageIncident } from '../../shared/types/incidentTriage';
import { useCreateIncidentAdoIssue } from '../hooks/useIncidentTriage';
import styles from './IncidentTriageWorkbench.module.css';

interface IncidentTriageAdoPanelProps {
  project: string;
  incident: IncidentTriageIncident;
  defaultAssignee: string | null;
  onClose: () => void;
  'data-testid'?: string;
}

function defaultDescription(incident: IncidentTriageIncident): string {
  const parts: string[] = [];
  if (incident.description) parts.push(`Incident description:\n${incident.description}`);
  const result = incident.latestAnalysis?.result;
  if (result) {
    parts.push(`AI triage summary (${result.verdict}, ${result.severity}):\n${result.summary}`);
    if (result.nextAction) parts.push(`Next action:\n${result.nextAction}`);
    if (result.suggestedFix) parts.push(`Suggested fix:\n${result.suggestedFix}`);
  }
  return parts.join('\n\n') || incident.shortDescription || incident.number;
}

export const IncidentTriageAdoPanel: React.FC<IncidentTriageAdoPanelProps> = ({
  project,
  incident,
  defaultAssignee,
  onClose,
  'data-testid': dataTestId,
}) => {
  const [title, setTitle] = useState(
    `[${incident.number}] ${incident.shortDescription ?? 'Production Issue'}`.slice(0, 255),
  );
  const [description, setDescription] = useState(() => defaultDescription(incident));
  const [assignedTo, setAssignedTo] = useState(defaultAssignee ?? '');
  const seededAssigneeRef = useRef(Boolean(defaultAssignee));
  const createIssue = useCreateIncidentAdoIssue();

  useEffect(() => {
    if (!seededAssigneeRef.current && defaultAssignee) {
      seededAssigneeRef.current = true;
      setAssignedTo(defaultAssignee);
    }
  }, [defaultAssignee]);

  const onSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    createIssue.mutate(
      {
        project,
        id: incident.id,
        payload: {
          title: title.trim(),
          description: description.trim(),
          assignedTo: assignedTo.trim() || undefined,
        },
      },
      { onSuccess: () => onClose() },
    );
  };

  return (
    <form
      className={styles.adoPanel}
      onSubmit={onSubmit}
      {...{ 'data-testid': dataTestId ?? 'incident-triage-ado-form' }}
    >
      <div className={styles.sectionHeader}>
        <h3 className={styles.sectionTitle}>Create ADO Production Issue</h3>
        <button
          type="button"
          className={styles.secondaryButton}
          onClick={onClose}
          {...{ 'data-testid': 'incident-triage-ado-cancel' }}
        >
          Cancel
        </button>
      </div>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>Title</span>
        <input
          type="text"
          className={styles.input}
          maxLength={255}
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          {...{ 'data-testid': 'incident-triage-ado-title' }}
        />
      </label>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>Assign to (name or email, optional)</span>
        <input
          type="text"
          className={styles.input}
          placeholder="Uses project default assignee when blank"
          value={assignedTo}
          onChange={(e) => setAssignedTo(e.target.value)}
          {...{ 'data-testid': 'incident-triage-ado-assignee' }}
        />
      </label>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>Description</span>
        <textarea
          className={styles.textarea}
          rows={6}
          required
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          {...{ 'data-testid': 'incident-triage-ado-description' }}
        />
      </label>
      {createIssue.isError ? (
        <p className={styles.errorText} role="alert" {...{ 'data-testid': 'incident-triage-ado-error' }}>
          {createIssue.error.message}
        </p>
      ) : null}
      <div className={styles.actionRow}>
        <button
          type="submit"
          className={styles.primaryButton}
          disabled={createIssue.isPending || title.trim() === '' || description.trim() === ''}
          {...{ 'data-testid': 'incident-triage-ado-submit' }}
        >
          {createIssue.isPending ? 'Creating…' : 'Create Production Issue'}
        </button>
      </div>
    </form>
  );
};
