import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Download } from 'lucide-react';
import type {
  PlaybookGraph,
  PlaybookLayoutPositions,
  PlaybookStepRunStatus,
} from '../../shared/types/playbook';
import { layoutPlaybookGraph, positionsOverlap } from '../utils/playbookCanvasLayout';
import { relativeTime, runStatusLabel } from './playbookStatusFormat';
import { usePlaybookRun, usePlaybookStepOutput } from '../hooks/usePlaybookRuns';
import { usePlaybookRunInvalidation } from '../hooks/usePlaybookRunInvalidation';
import {
  usePlaybookVersionGraph,
  usePlaybookVersionLayout,
} from '../hooks/usePlaybookCanvas';
import { usePlaybookStepPalette } from '../hooks/usePlaybookCanvas';
import { PlaybookRunActions } from './PlaybookRunActions';
import { PlaybookGateReviewPanel } from './PlaybookGateReviewPanel';
import { PlaybookCanvas } from './PlaybookCanvas';
import { PlaybookLiveStepPanel } from './PlaybookLiveStepPanel';
import { stepMeta } from './playbookStepCatalog';
import {
  approvalReportSource,
  reportText,
  type ApprovalReportSource,
} from '../utils/playbookApprovalReport';
import styles from './PlaybookCanvas.module.css';

const EMPTY_GRAPH: PlaybookGraph = { nodes: [], edges: [] };

/** The approval's report, fetched when the earlier step's output was too large to keep on its row. */
function useApprovalReport(
  project: string,
  runId: string,
  source: ApprovalReportSource | null,
): { report: string | null; status: 'pending' | 'ready' | 'load-failed' } {
  const savedStepRunId = source?.kind === 'saved' ? source.stepRunId : null;
  const saved = usePlaybookStepOutput(project, runId, savedStepRunId, savedStepRunId !== null);
  if (source?.kind === 'inline') return { report: source.report, status: 'ready' };
  if (!savedStepRunId) return { report: null, status: 'ready' };
  if (saved.isError) return { report: null, status: 'load-failed' };
  const report = reportText(saved.data);
  return { report, status: report || saved.data ? 'ready' : 'pending' };
}

interface PlaybookLiveRunPageProps {
  project: string;
  runId: string;
}

export const PlaybookLiveRunPage: React.FC<PlaybookLiveRunPageProps> = ({ project, runId }) => {
  const run = usePlaybookRun(project, runId);
  usePlaybookRunInvalidation(project, runId, true);

  const definitionId = run.data?.definitionId ?? null;
  const versionId = run.data?.definitionVersionId ?? null;
  const graphQuery = usePlaybookVersionGraph(project, definitionId, versionId, true);
  const layoutQuery = usePlaybookVersionLayout(project, definitionId, versionId, true);
  const palette = usePlaybookStepPalette(project, true);
  const [tidiedPositions, setTidiedPositions] = useState<PlaybookLayoutPositions | null>(null);
  const [selectedStepRunId, setSelectedStepRunId] = useState<string | null>(null);
  const [panelExpanded, setPanelExpanded] = useState(false);
  const [panelDismissed, setPanelDismissed] = useState(false);

  const stepLabels = useMemo(() => {
    const map: Record<string, string> = {};
    for (const item of palette.data?.items ?? []) {
      map[item.stepType] = item.label;
    }
    return map;
  }, [palette.data?.items]);

  const stepStatusByNodeId = useMemo(() => {
    const map: Record<string, PlaybookStepRunStatus> = {};
    for (const step of run.data?.steps ?? []) {
      map[step.stepId] = step.status;
    }
    return map;
  }, [run.data?.steps]);

  const savedPositions = layoutQuery.data?.positions;
  const versionGraph = graphQuery.data?.graph;
  useEffect(() => {
    setTidiedPositions(null);
    if (!savedPositions || !versionGraph || !positionsOverlap(savedPositions)) return undefined;
    let cancelled = false;
    void layoutPlaybookGraph(versionGraph).then((next) => {
      if (!cancelled) setTidiedPositions(next);
    });
    return () => {
      cancelled = true;
    };
  }, [savedPositions, versionGraph]);

  const graph = graphQuery.data?.graph ?? EMPTY_GRAPH;
  const steps = run.data?.steps ?? [];
  const selectedStep = steps.find((step) => step.id === selectedStepRunId) ?? null;
  const activeStep = [...steps]
    .reverse()
    .find((step) => step.status === 'running' || step.status === 'suspended');
  const retryableStep = steps.find(
    (step) => step.stepId === run.data?.currentStepId && step.status === 'failed_retryable',
  );
  // With nothing picked, the panel follows whatever needs attention: the running step, or the one
  // that failed and can be retried.
  const panelStep = selectedStep ?? (panelDismissed ? null : activeStep ?? retryableStep ?? null);
  const graphReady = Boolean(graphQuery.data);
  const gateReport = useApprovalReport(
    project,
    runId,
    graphReady && run.data?.suspension?.stepId
      ? approvalReportSource(steps, graph.edges, run.data.suspension.stepId)
      : null,
  );
  const panelReport = useApprovalReport(
    project,
    runId,
    graphReady && panelStep ? approvalReportSource(steps, graph.edges, panelStep.stepId) : null,
  );

  const runSteps = run.data?.steps;
  const exportedDeliverables = useMemo(
    () =>
      (runSteps ?? [])
        .filter(
          (step) =>
            step.stepType === 'export-template'
            && step.status === 'completed'
            && typeof step.outputInline?.fileName === 'string'
            && step.outputInline.fileName.length > 0,
        )
        .map((step) => ({
          stepRunId: step.id,
          stepId: step.stepId,
          fileName: step.outputInline!.fileName as string,
          url:
            `/api/playbooks/runs/${encodeURIComponent(runId)}`
            + `/steps/${encodeURIComponent(step.id)}`
            + `/artifact?project=${encodeURIComponent(project)}`,
        })),
    [project, runId, runSteps],
  );

  if (run.isPending) {
    return <p className={styles.loading}>Loading run…</p>;
  }

  if (run.isError || !run.data) {
    return <p className={styles.error}>Could not load this run.</p>;
  }

  const positions = tidiedPositions ?? layoutQuery.data?.positions ?? {};

  const openStep = (stepRunId: string, expand: boolean) => {
    setSelectedStepRunId(stepRunId);
    setPanelDismissed(false);
    if (expand) setPanelExpanded(true);
  };

  return (
    <div className={styles.livePage} {...{ 'data-testid': 'playbook-live-run-page' }}>
      <header className={styles.liveHeader}>
        <Link
          to={`/playbooks/${run.data.definitionId}`}
          className={styles.liveBack}
          aria-label="Back to playbook dashboard"
          {...{ 'data-testid': 'playbook-live-run-back' }}
        >
          <ArrowLeft size={16} aria-hidden />
        </Link>
        <div>
          <h1 className={styles.liveTitle}>{run.data.definitionName}</h1>
          <p className={styles.liveMeta}>
            {runStatusLabel(run.data.status)} · version {run.data.versionNumber} · started{' '}
            {relativeTime(run.data.startedAt)} by {run.data.initiatorUserId}
          </p>
        </div>
        <div className={styles.liveToolbar}>
          {activeStep ? (
            <button
              type="button"
              className={styles.liveWatch}
              onClick={() => openStep(activeStep.id, true)}
              {...{ 'data-testid': "playbook-live-run-watch" }}
            >
              <span className={styles.liveDot} aria-hidden />
              {activeStep.status === 'suspended' ? 'Waiting on' : 'Running'} {activeStep.title ?? stepMeta(activeStep.stepType).title}
              {' · '}View log
            </button>
          ) : null}
          <PlaybookRunActions run={run.data} variant="toolbar" />
        </div>
      </header>

      {exportedDeliverables.length > 0 ? (
        <section
          className={styles.deliverablesBar}
          aria-label="Exported deliverables"
          {...{ 'data-testid': 'playbook-live-run-deliverables' }}
        >
          <span className={styles.deliverablesLabel}>Deliverables</span>
          <div className={styles.deliverablesList}>
            {exportedDeliverables.map((item) => (
              <a
                key={item.stepRunId}
                href={item.url}
                download={item.fileName}
                className={styles.deliverableLink}
                {...{ 'data-testid': `playbook-deliverable-download-${item.stepId}` }}
              >
                <Download size={13} aria-hidden />
                <span>{item.fileName}</span>
              </a>
            ))}
          </div>
        </section>
      ) : null}

      <div className={styles.liveFrame}>
        <PlaybookGateReviewPanel
          project={project}
          run={run.data}
          variant="floating"
          report={gateReport.report}
          onOpenDetails={(stepRunId) => openStep(stepRunId, true)}
          {...{ 'data-testid': 'playbook-gate-review-panel' }}
        />
        {graphQuery.isPending ? (
          <p className={styles.loading}>Loading graph…</p>
        ) : (
          <PlaybookCanvas
            graph={graph}
            positions={positions}
            stepLabels={stepLabels}
            readOnly
            stepStatusByNodeId={stepStatusByNodeId}
            selectedNodeId={panelStep?.stepId ?? null}
            onSelectNode={(nodeId) => {
              const step = nodeId
                ? run.data.steps.find((candidate) => candidate.stepId === nodeId)
                : undefined;
              if (step) {
                openStep(step.id, false);
              } else if (nodeId === null) {
                setPanelExpanded(false);
              }
            }}
          />
        )}
        {panelStep ? (
          <PlaybookLiveStepPanel
            key={panelStep.id}
            {...{ 'data-testid': 'playbook-live-step-panel' }}
            project={project}
            runId={runId}
            step={panelStep}
            suspension={run.data.suspension}
            report={panelReport.report}
            reportStatus={!graphReady
              ? graphQuery.isError ? 'unavailable' : 'pending'
              : panelReport.status}
            expanded={panelExpanded}
            onExpandedChange={setPanelExpanded}
            onClose={() => {
              setSelectedStepRunId(null);
              setPanelDismissed(true);
              setPanelExpanded(false);
            }}
          />
        ) : null}
      </div>
    </div>
  );
};

export default PlaybookLiveRunPage;
