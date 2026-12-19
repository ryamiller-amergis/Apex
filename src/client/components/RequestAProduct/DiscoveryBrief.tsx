import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { AdminRequestView } from '../../hooks/useProductRequestAdmin';
import { useProjects } from '../../hooks/useProjects';
import styles from './RequestAProduct.module.css';

function initialBrief(data: AdminRequestView) {
  const { request, problem, budget, targetDate, constraints } = data.answers;
  const evaluation = data.evaluationRuns[0]?.result?.evaluation;
  const checks = evaluation?.decision?.internalChecks ?? [];
  const assumptions = evaluation?.assessment?.assumptions ?? [];
  return [
    'Start requirements discovery. Confirm the outcome, compare viable approaches and define the smallest useful pilot. Do not assume approval for delivery.',
    request && `Request: ${request}`,
    problem && `Problem: ${problem}`,
    constraints && `Constraints: ${constraints}`,
    budget && `Requested budget: ${budget}`,
    targetDate && `Target date: ${targetDate}`,
    checks.length && `Platform team to verify:\n- ${checks.join('\n- ')}`,
    assumptions.length && `Assumptions to validate:\n- ${assumptions.slice(0, 3).join('\n- ')}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

function ProjectDestination({ title, brief }: { title: string; brief: string }) {
  const projects = useProjects();
  const navigate = useNavigate();
  const [project, setProject] = useState('');
  if (projects.isLoading) return <p role="status">Loading available projects…</p>;
  if (projects.isError)
    return (
      <button
        type="button"
        className={styles.ghostButton}
        onClick={() => void projects.refetch()}
        data-testid="discovery-retry-projects-btn"
      >
        Retry loading projects
      </button>
    );
  if (!projects.data?.length) return <p>No projects are available. You can still download the brief.</p>;
  return (
    <>
      <div className={styles.field}>
        <label htmlFor="discovery-project">Existing project</label>
        <select
          id="discovery-project"
          value={project}
          onChange={(event) => setProject(event.target.value)}
          data-testid="discovery-project-select"
        >
          <option value="">Select a project</option>
          {projects.data.map(({ id, name }) => (
            <option key={id} value={name}>
              {name}
            </option>
          ))}
        </select>
      </div>
      <p className={styles.hint}>
        Review the title and brief for private information. The interview opens for editing. Nothing is sent until you start it.
      </p>
      <button
        type="button"
        className={styles.primaryButton}
        disabled={!brief.trim() || !title.trim() || !projects.data.some((item) => item.name === project)}
        data-testid="discovery-open-interview-btn"
        onClick={() =>
          navigate(`/backlog/interview/new?project=${encodeURIComponent(project)}`, {
            state: { productDiscovery: { title: title.trim(), brief: brief.trim(), project } },
          })
        }
      >
        Open interview in project
      </button>
    </>
  );
}

interface DiscoveryBriefProps {
  data: AdminRequestView;
  route: boolean;
  manual: boolean;
  onRoute: () => void;
}

export function DiscoveryBrief({ data, route, manual, onRoute }: DiscoveryBriefProps) {
  const [title, setTitle] = useState(data.title);
  const [brief, setBrief] = useState(() => initialBrief(data));
  const download = () => {
    const url = URL.createObjectURL(new Blob([`${title.trim()}\n\n${brief.trim()}`], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'discovery-brief.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className={styles.form} data-testid="discovery-brief">
      <h3 className={styles.subheading}>Discovery brief</h3>
      <p className={styles.hint}>
        Edit the working assumptions here. Download the brief to keep your changes. Discovery does not approve delivery or create
        a project.
      </p>
      <div className={styles.field}>
        <label htmlFor="discovery-title">Discovery title</label>
        <input
          id="discovery-title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          data-testid="discovery-title-input"
        />
      </div>
      <div className={styles.field}>
        <label htmlFor="discovery-notes">Requirements and assumptions</label>
        <textarea
          id="discovery-notes"
          rows={9}
          value={brief}
          onChange={(event) => setBrief(event.target.value)}
          data-testid="discovery-notes-textarea"
        />
      </div>
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.ghostButton}
          disabled={!title.trim() || !brief.trim()}
          onClick={download}
          data-testid="discovery-download-btn"
        >
          Download brief
        </button>
        {!manual && !route && (
          <button
            type="button"
            className={styles.primaryButton}
            onClick={onRoute}
            data-testid="discovery-continue-interview-btn"
          >
            Continue to a project interview
          </button>
        )}
      </div>
      {!manual && route && <ProjectDestination title={title} brief={brief} />}
    </div>
  );
}
