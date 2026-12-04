import React, { useEffect, useMemo, useState } from 'react';
import {
  Beaker,
  BookOpen,
  CheckCircle2,
  Download,
  Edit3,
  FileSearch,
  FolderGit2,
  Layers,
  MessageSquareText,
  Play,
  Plus,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type {
  HarnessWorkflowInput,
  HarnessWorkflowMode,
  HarnessWorkflowRecord,
} from '../../shared/types/learningHarness';
import { HARNESS_WORKFLOW_MODE_META } from '../../shared/types/learningHarness';
import { useMyPermissions } from '../hooks/useRbac';
import {
  useCreateHarnessWorkflow,
  useCreateTrainingExample,
  useDeleteHarnessWorkflow,
  useDeleteTrainingExample,
  useHarnessKnowledge,
  useHarnessKnowledgeFile,
  useHarnessReviewById,
  useHarnessReviewByRun,
  useLaunchHarnessWorkflow,
  useLearningHarnessOverview,
  useRunPromptfooEval,
  useUpdateHarnessWorkflow,
} from '../hooks/useLearningHarness';
import { LearningHarnessReviewView } from './LearningHarnessReviewView';
import { LearningHarnessRunModal } from './LearningHarnessRunModal';
import { LearningHarnessWorkflowModal } from './LearningHarnessWorkflowModal';
import styles from './LearningHarnessPage.module.css';

interface LearningHarnessPageProps {
  project: string;
  initialRunId?: string | null;
  initialReviewId?: string | null;
}

type MainTab = 'workspace' | 'training' | 'knowledge';

function artifactDownloadUrl(project: string, runId: string, stepRunId: string): string {
  return `/api/playbooks/runs/${encodeURIComponent(runId)}/steps/${encodeURIComponent(stepRunId)}/artifact?project=${encodeURIComponent(project)}`;
}

export const LearningHarnessPage: React.FC<LearningHarnessPageProps> = ({
  project,
  initialRunId = null,
  initialReviewId = null,
}) => {
  const navigate = useNavigate();
  const { can } = useMyPermissions(project);
  const canAuthor = can('playbooks:author');
  const canRun = can('playbooks:run');

  // data-testid-exempt — TypeScript generic type parameter, not JSX
  const [activeTab, setActiveTab] = useState<MainTab>('workspace');
  const [selectedRunId, setSelectedRunId] = useState<string | null>(initialRunId);
  const [selectedReviewId, setSelectedReviewId] = useState<string | null>(initialReviewId);
  const [workflowModalOpen, setWorkflowModalOpen] = useState(false);
  const [editingWorkflow, setEditingWorkflow] = useState<HarnessWorkflowRecord | null>(null);
  const [launchingWorkflow, setLaunchingWorkflow] = useState<HarnessWorkflowRecord | null>(null);
  const [selectedKnowledgePath, setSelectedKnowledgePath] = useState<string | null>(null);

  // Add Golden Training Example form state
  const [showAddExample, setShowAddExample] = useState(false);
  const [exTitle, setExTitle] = useState('');
  const [exWorkflowId, setExWorkflowId] = useState('');
  const [exMode, setExMode] = useState<HarnessWorkflowMode>('qa-grounding');
  const [exInputSummary, setExInputSummary] = useState('');
  const [exExpectedAnswer, setExExpectedAnswer] = useState('');
  const [exCitationSource, setExCitationSource] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    setSelectedRunId(initialRunId);
    setSelectedReviewId(initialReviewId);
  }, [initialRunId, initialReviewId]);

  const overviewQuery = useLearningHarnessOverview(project);
  const knowledgeQuery = useHarnessKnowledge(project, activeTab === 'knowledge');
  const knowledgeFileQuery = useHarnessKnowledgeFile(project, selectedKnowledgePath);

  const reviewByRunQuery = useHarnessReviewByRun(project, selectedRunId);
  const reviewByIdQuery = useHarnessReviewById(project, selectedRunId ? null : selectedReviewId);
  const activeReview = reviewByRunQuery.data ?? reviewByIdQuery.data ?? null;
  const activeReviewLoading =
    (Boolean(selectedRunId) && reviewByRunQuery.isLoading) ||
    (Boolean(selectedReviewId) && reviewByIdQuery.isLoading);

  const createWorkflowMutation = useCreateHarnessWorkflow(project);
  const updateWorkflowMutation = useUpdateHarnessWorkflow(project);
  const deleteWorkflowMutation = useDeleteHarnessWorkflow(project);
  const launchWorkflowMutation = useLaunchHarnessWorkflow(project);
  const createExampleMutation = useCreateTrainingExample(project);
  const deleteExampleMutation = useDeleteTrainingExample(project);
  const runEvalMutation = useRunPromptfooEval(project);

  const overview = overviewQuery.data;
  const workflows = overview?.workflows ?? [];
  const runs = overview?.runs ?? [];
  const pendingRuns = useMemo(
    () => runs.filter((r) => r.hasPendingGate || r.reviewStatus === 'pending'),
    [runs],
  );
  const trainingExamples = overview?.trainingExamples ?? [];
  const evalRuns = overview?.recentEvalRuns ?? [];
  const availablePlaybooks = overview?.availablePlaybooks ?? [];

  const openReviewForRun = (runId: string) => {
    setSelectedReviewId(null);
    setSelectedRunId(runId);
    navigate(`/learning-harness/runs/${encodeURIComponent(runId)}`);
  };

  const openReviewById = (reviewId: string) => {
    setSelectedRunId(null);
    setSelectedReviewId(reviewId);
    navigate(`/learning-harness/reviews/${encodeURIComponent(reviewId)}`);
  };

  const closeReview = () => {
    setSelectedRunId(null);
    setSelectedReviewId(null);
    navigate('/learning-harness');
  };

  const handleSaveWorkflow = async (
    // data-testid-exempt — TypeScript generic type parameter, not JSX
    input: Omit<HarnessWorkflowInput, 'project'>,
    workflowId?: string,
  ) => {
    setErrorMessage(null);
    if (workflowId) {
      await updateWorkflowMutation.mutateAsync({ workflowId, patch: input });
      setStatusMessage(`Updated workflow "${input.name}".`);
    } else {
      await createWorkflowMutation.mutateAsync(input);
      setStatusMessage(`Created workflow "${input.name}".`);
    }
    setWorkflowModalOpen(false);
    setEditingWorkflow(null);
  };

  const handleLaunchWorkflow = async (payload: {
    runLabel?: string;
    files?: Array<{ path: string; label?: string; mimeType?: string }>;
    uploadBatchId?: string;
    questions?: string[];
    notes?: string;
  }) => {
    if (!launchingWorkflow) return;
    setErrorMessage(null);
    const result = await launchWorkflowMutation.mutateAsync({
      workflowId: launchingWorkflow.id,
      ...payload,
    });
    setLaunchingWorkflow(null);
    if (result.kind === 'direct-review') {
      openReviewById(result.reviewId);
    } else {
      setStatusMessage(
        `Started "${launchingWorkflow.name}" run (${result.runId.slice(0, 8)}). It will appear in Needs Review as soon as the agent reaches the approval gate.`,
      );
    }
  };

  const handleRunEval = async (workflowId: string, workflowName: string) => {
    setErrorMessage(null);
    try {
      const result = await runEvalMutation.mutateAsync({ workflowId });
      setStatusMessage(
        `Promptfoo evaluation for "${workflowName}" finished: ${result.passedChecks}/${result.totalChecks} assertions passed.`,
      );
      setActiveTab('training');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Promptfoo evaluation failed');
    }
  };

  const handleAddExample = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!exTitle.trim() || !exInputSummary.trim()) return;
    setErrorMessage(null);
    try {
      await createExampleMutation.mutateAsync({
        workflowId: exWorkflowId || null,
        mode: exMode,
        title: exTitle.trim(),
        inputSummary: exInputSummary.trim(),
        expectedOutput: { answer: exExpectedAnswer.trim() },
        referenceCitations: exCitationSource.trim()
          ? [{ sourceType: 'repo-file', repoPath: exCitationSource.trim() }]
          : [],
      });
      setExTitle('');
      setExInputSummary('');
      setExExpectedAnswer('');
      setExCitationSource('');
      setShowAddExample(false);
      setStatusMessage('Added Golden Training Example.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not add training example');
    }
  };

  if (selectedRunId || selectedReviewId) {
    return (
      <div className={styles.page}>
        {activeReviewLoading ? (
          <div className={styles.emptyState}>Loading side-by-side review workbench...</div>
        ) : activeReview ? (
          <LearningHarnessReviewView
            project={project}
            review={activeReview}
            canSubmit={canRun}
            onBack={closeReview}
          />
        ) : (
          <div className={styles.emptyState}>
            <p>Could not load review for this run.</p>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={closeReview}
              data-testid="review-error-back-btn"
            >
              Back to Learning Harness
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={styles.page} data-testid="learning-harness-page">
      {/* Header */}
      <div className={styles.header}>
        <div className={styles.headerTitleGroup}>
          <div className={styles.eyebrow}>Learning Harness · {project}</div>
          <h1 className={styles.title}>Department Training &amp; Validation Workbench</h1>
          <p className={styles.subtitle}>
            Define multi-mode workflows (document validation, Q&amp;A grounding, rubric audits), verify deliverables side-by-side against source pages, repo rules, and MCP servers, and train continuously with Promptfoo &amp; Skill Learning.
          </p>
        </div>
        <div className={styles.headerActions}>
          {canAuthor && (
            <button
              type="button"
              className={styles.primaryBtn}
              onClick={() => {
                setEditingWorkflow(null);
                setWorkflowModalOpen(true);
              }}
              data-testid="new-harness-workflow-btn"
            >
              <Plus size={15} /> New Workflow
            </button>
          )}
        </div>
      </div>

      {statusMessage && <div className={styles.quoteBox}>{statusMessage}</div>}
      {errorMessage && <div className={styles.errorBox}>{errorMessage}</div>}

      {/* KPI Strip */}
      <div className={styles.kpiGrid}>
        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>Workflows</span>
          <span className={styles.kpiValue}>{workflows.length}</span>
          <span className={styles.kpiHint}>Document, Q&amp;A &amp; Rubric</span>
        </div>
        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>Needs Review</span>
          <span className={styles.kpiValue}>{pendingRuns.length}</span>
          <span className={styles.kpiHint}>Ready for side-by-side sign-off</span>
        </div>
        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>Unedited Acceptance</span>
          <span className={styles.kpiValue}>
            {overview?.metrics.uneditedAcceptanceRate !== null &&
            overview?.metrics.uneditedAcceptanceRate !== undefined
              ? `${overview.metrics.uneditedAcceptanceRate}%`
              : '—'}
          </span>
          <span className={styles.kpiHint}>
            {overview?.metrics.approvedReviews ?? 0} approved reviews
          </span>
        </div>
        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>Promptfoo Pass Rate</span>
          <span className={styles.kpiValue}>
            {overview?.metrics.latestPromptfooPassRate !== null &&
            overview?.metrics.latestPromptfooPassRate !== undefined
              ? `${overview.metrics.latestPromptfooPassRate}%`
              : '—'}
          </span>
          <span className={styles.kpiHint}>{evalRuns.length} recent eval run(s)</span>
        </div>
        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>Golden Examples</span>
          <span className={styles.kpiValue}>{overview?.metrics.trainingExampleCount ?? 0}</span>
          <span className={styles.kpiHint}>Saved ground-truth benchmarks</span>
        </div>
      </div>

      {/* Main Tabs */}
      <div className={styles.tabBar} role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'workspace'}
          className={`${styles.tab} ${activeTab === 'workspace' ? styles.tabActive : ''}`}
          onClick={() => setActiveTab('workspace')}
          data-testid="harness-tab-workspace"
        >
          <Layers size={15} /> Workflows &amp; Queue
          {pendingRuns.length > 0 && <span className={styles.tabBadge}>{pendingRuns.length}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'training'}
          className={`${styles.tab} ${activeTab === 'training' ? styles.tabActive : ''}`}
          onClick={() => setActiveTab('training')}
          data-testid="harness-tab-training"
        >
          <Beaker size={15} /> Training &amp; Promptfoo Evals
          <span className={styles.tabBadge}>{trainingExamples.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'knowledge'}
          className={`${styles.tab} ${activeTab === 'knowledge' ? styles.tabActive : ''}`}
          onClick={() => setActiveTab('knowledge')}
          data-testid="harness-tab-knowledge"
        >
          <FolderGit2 size={15} /> Knowledge &amp; MCP
        </button>
      </div>

      {/* TAB 1: WORKFLOWS & QUEUE */}
      {activeTab === 'workspace' && (
        <>
          <div className={styles.section}>
            <div className={styles.sectionHeader}>
              <h2 className={styles.sectionTitle}>Configured Workflows</h2>
            </div>

            {overviewQuery.isLoading ? (
              <div className={styles.emptyState}>Loading workflows...</div>
            ) : workflows.length === 0 ? (
              <div className={styles.emptyState}>
                <p>No Learning Harness workflows are configured for {project} yet.</p>
                {canAuthor && (
                  <button
                    type="button"
                    className={styles.primaryBtn}
                    onClick={() => setWorkflowModalOpen(true)}
                    data-testid="empty-create-workflow-btn"
                  >
                    <Plus size={15} /> Define Your First Workflow
                  </button>
                )}
              </div>
            ) : (
              <div className={styles.workflowGrid}>
                {workflows.map((wf) => (
                  <div key={wf.id} className={styles.card} data-testid={`workflow-card-${wf.id}`}>
                    <div className={styles.cardHeader}>
                      <div>
                        <h3 className={styles.cardTitle}>{wf.name}</h3>
                        {wf.description && <p className={styles.cardDesc}>{wf.description}</p>}
                      </div>
                      <span className={styles.pill}>
                        {wf.mode === 'document-validation' ? (
                          <FileSearch size={12} />
                        ) : wf.mode === 'qa-grounding' ? (
                          <MessageSquareText size={12} />
                        ) : (
                          <ShieldCheck size={12} />
                        )}
                        {HARNESS_WORKFLOW_MODE_META[wf.mode].shortLabel}
                      </span>
                    </div>

                    <div className={styles.pillRow}>
                      {wf.playbookDefinitionId && (
                        <span className={styles.pill}>Playbook Linked</span>
                      )}
                      {wf.skillPath && <span className={styles.pill}>Skill: {wf.skillPath}</span>}
                      {wf.mcpServerIds.length > 0 && (
                        <span className={styles.pill}>
                          <Server size={11} /> {wf.mcpServerIds.length} MCP server(s)
                        </span>
                      )}
                      {(wf.reviewBlueprint?.fields.length ?? 0) > 0 && (
                        <span className={styles.pill}>
                          {wf.reviewBlueprint?.fields.length} blueprint field(s)
                        </span>
                      )}
                      {(wf.promptfooAssertions.length > 0 || wf.promptfooSuitePath) && (
                        <span className={styles.pill}>Promptfoo enabled</span>
                      )}
                    </div>

                    <div className={styles.cardFooter}>
                      <div className={styles.actionGroup}>
                        {canRun && (
                          <button
                            type="button"
                            className={styles.primaryBtn}
                            onClick={() => setLaunchingWorkflow(wf)}
                            data-testid={`workflow-run-btn-${wf.id}`}
                          >
                            <Play size={13} /> Run
                          </button>
                        )}
                        {canRun && (
                          <button
                            type="button"
                            className={styles.secondaryBtn}
                            onClick={() => handleRunEval(wf.id, wf.name)}
                            disabled={runEvalMutation.isPending}
                            data-testid={`workflow-eval-btn-${wf.id}`}
                          >
                            <Beaker size={13} /> Evaluate
                          </button>
                        )}
                      </div>
                      {canAuthor && (
                        <div className={styles.actionGroup}>
                          <button
                            type="button"
                            className={styles.secondaryBtn}
                            onClick={() => {
                              setEditingWorkflow(wf);
                              setWorkflowModalOpen(true);
                            }}
                            data-testid={`workflow-edit-btn-${wf.id}`}
                          >
                            <Edit3 size={13} /> Edit
                          </button>
                          <button
                            type="button"
                            className={styles.dangerBtn}
                            onClick={() => deleteWorkflowMutation.mutate(wf.id)}
                            data-testid={`workflow-delete-btn-${wf.id}`}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Needs Review Inbox */}
          <div className={styles.section}>
            <div className={styles.sectionHeader}>
              <h2 className={styles.sectionTitle}>Needs Review ({pendingRuns.length})</h2>
            </div>

            {pendingRuns.length === 0 ? (
              <div className={styles.emptyState}>
                All caught up — no runs or Q&amp;A sessions are waiting for review right now.
              </div>
            ) : (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Workflow / Playbook</th>
                      <th>Run</th>
                      <th>Missing Inputs</th>
                      <th>Found Items</th>
                      <th>Started</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pendingRuns.map((item) => (
                      <tr key={item.runId}>
                        <td>
                          <strong>{item.workflowName || item.definitionName}</strong>
                        </td>
                        <td>{item.runId.slice(0, 8)}</td>
                        <td>
                          <span className={`${styles.pill} ${styles.pillWarn}`}>
                            {item.missingInputCount}
                          </span>
                        </td>
                        <td>
                          <span className={styles.pill}>{item.foundItemCount}</span>
                        </td>
                        <td>{new Date(item.startedAt).toLocaleString()}</td>
                        <td>
                          <button
                            type="button"
                            className={styles.primaryBtn}
                            onClick={() => openReviewForRun(item.runId)}
                            data-testid={`queue-open-review-${item.runId}`}
                          >
                            Open Side-by-Side Review
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Recent Runs & Deliverables */}
          <div className={styles.section}>
            <h2 className={styles.sectionTitle}>Recent Runs &amp; Exported Deliverables</h2>
            {runs.length === 0 ? (
              <div className={styles.emptyState}>No recent Playbook runs yet.</div>
            ) : (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Workflow / Playbook</th>
                      <th>Status</th>
                      <th>Started</th>
                      <th>Deliverables</th>
                      <th>Inspect</th>
                    </tr>
                  </thead>
                  <tbody>
                    {runs.map((run) => (
                      <tr key={run.runId}>
                        <td>
                          <strong>{run.workflowName || run.definitionName}</strong>
                          <div className={styles.fieldGroupHint}>{run.runId.slice(0, 8)}</div>
                        </td>
                        <td>
                          <span
                            className={`${styles.pill} ${
                              run.status === 'succeeded'
                                ? styles.pillSuccess
                                : run.status === 'failed'
                                ? styles.pillError
                                : styles.pillWarn
                            }`}
                          >
                            {run.status}
                          </span>
                        </td>
                        <td>{new Date(run.startedAt).toLocaleString()}</td>
                        <td>
                          <div className={styles.actionGroup}>
                            {run.exportedArtifacts.length === 0 ? (
                              <span className={styles.fieldGroupHint}>—</span>
                            ) : (
                              run.exportedArtifacts.map((art) => (
                                <a
                                  key={art.stepRunId}
                                  href={artifactDownloadUrl(project, run.runId, art.stepRunId)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className={styles.downloadLink}
                                  data-testid={`run-artifact-${run.runId}-${art.fileName}`}
                                >
                                  <Download size={12} /> {art.fileName}
                                </a>
                              ))
                            )}
                          </div>
                        </td>
                        <td>
                          <button
                            type="button"
                            className={styles.secondaryBtn}
                            onClick={() => openReviewForRun(run.runId)}
                            data-testid={`recent-run-review-${run.runId}`}
                          >
                            Open Review
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* TAB 2: TRAINING & PROMPTFOO EVALS */}
      {activeTab === 'training' && (
        <>
          <div className={styles.section}>
            <div className={styles.sectionHeader}>
              <div>
                <h2 className={styles.sectionTitle}>
                  Golden Training Dataset ({trainingExamples.length})
                </h2>
                <span className={styles.fieldGroupHint}>
                  Verified ground-truth examples across document validations, Q&amp;A grounding, rubric audits, and MCP lookups.
                </span>
              </div>
              {canRun && (
                <button
                  type="button"
                  className={styles.primaryBtn}
                  onClick={() => setShowAddExample((v) => !v)}
                  data-testid="toggle-add-training-example-btn"
                >
                  <Sparkles size={14} /> {showAddExample ? 'Hide Form' : 'Add Golden Example'}
                </button>
              )}
            </div>

            {showAddExample && (
              <form
                className={styles.card}
                onSubmit={handleAddExample}
                data-testid="add-training-example-form"
              >
                <div className={styles.twoCol}>
                  <input
                    className={styles.input}
                    value={exTitle}
                    onChange={(e) => setExTitle(e.target.value)}
                    placeholder="Example title (e.g. LA County DPH Minimum Qualifications)"
                    data-testid="training-example-title-input"
                  />
                  <select
                    className={styles.select}
                    value={exWorkflowId}
                    onChange={(e) => setExWorkflowId(e.target.value)}
                    data-testid="training-example-workflow-select"
                  >
                    <option value="">Project-wide example</option>
                    {workflows.map((wf) => (
                      <option key={wf.id} value={wf.id}>
                        {wf.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className={styles.twoCol}>
                  <select
                    className={styles.select}
                    value={exMode}
                    onChange={(e) => setExMode(e.target.value as HarnessWorkflowMode)}
                    data-testid="training-example-kind-select"
                  >
                    <option value="qa-grounding">Q&amp;A Grounding</option>
                    <option value="document-validation">Document Validation</option>
                    <option value="rubric-audit">Rubric Audit</option>
                  </select>
                  <input
                    className={styles.input}
                    value={exCitationSource}
                    onChange={(e) => setExCitationSource(e.target.value)}
                    placeholder="Expected repo file / reference path (optional)"
                    data-testid="training-example-citation-input"
                  />
                </div>
                <textarea
                  className={styles.textarea}
                  rows={2}
                  value={exInputSummary}
                  onChange={(e) => setExInputSummary(e.target.value)}
                  placeholder="Input question, scenario, or source document summary..."
                  data-testid="training-example-input-summary"
                />
                <textarea
                  className={styles.textarea}
                  rows={2}
                  value={exExpectedAnswer}
                  onChange={(e) => setExExpectedAnswer(e.target.value)}
                  placeholder="Expected golden answer / criteria..."
                  data-testid="training-example-expected-answer"
                />
                <div className={styles.cardFooter}>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() => setShowAddExample(false)}
                    data-testid="training-example-cancel-btn"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className={styles.primaryBtn}
                    disabled={createExampleMutation.isPending}
                    data-testid="training-example-submit-btn"
                  >
                    Save Example
                  </button>
                </div>
              </form>
            )}

            {trainingExamples.length === 0 ? (
              <div className={styles.emptyState}>
                No golden training examples yet. Add one above or click “Save as Golden Training Example” inside any review!
              </div>
            ) : (
              <div className={styles.workflowGrid}>
                {trainingExamples.map((ex) => (
                  <div key={ex.id} className={styles.card} data-testid={`training-example-${ex.id}`}>
                    <div className={styles.cardHeader}>
                      <h3 className={styles.cardTitle}>{ex.title}</h3>
                      <span className={styles.pill}>
                        {HARNESS_WORKFLOW_MODE_META[ex.mode].shortLabel}
                      </span>
                    </div>
                    <p className={styles.cardDesc}>{ex.inputSummary}</p>
                    <div className={styles.cardFooter}>
                      <span className={styles.fieldGroupHint}>
                        {ex.referenceCitations.length} expected citation(s)
                      </span>
                      {canAuthor && (
                        <button
                          type="button"
                          className={styles.dangerBtn}
                          onClick={() => deleteExampleMutation.mutate(ex.id)}
                          data-testid={`delete-training-example-${ex.id}`}
                        >
                          <Trash2 size={13} /> Delete
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className={styles.section}>
            <h2 className={styles.sectionTitle}>Promptfoo Evaluation History</h2>
            {evalRuns.length === 0 ? (
              <div className={styles.emptyState}>
                No Promptfoo evaluations run yet. Click “Evaluate” on any workflow or submit a review.
              </div>
            ) : (
              <div className={styles.section}>
                {evalRuns.map((ev) => (
                  <div key={ev.id} className={styles.card} data-testid={`eval-run-${ev.id}`}>
                    <div className={styles.cardHeader}>
                      <div>
                        <h3 className={styles.cardTitle}>Suite: {ev.suiteRef}</h3>
                        <span className={styles.fieldGroupHint}>
                          {new Date(ev.createdAt).toLocaleString()}
                        </span>
                      </div>
                      <span
                        className={`${styles.pill} ${
                          ev.status === 'passed' ? styles.pillSuccess : styles.pillWarn
                        }`}
                      >
                        <CheckCircle2 size={12} /> {ev.passedChecks}/{ev.totalChecks} passed
                      </span>
                    </div>
                    {ev.results.map((r) => (
                      <div key={r.id} className={styles.promptfooRow}>
                        <span>
                          {r.passed ? '✓' : '✕'} {r.description}
                        </span>
                        <span className={styles.fieldGroupHint}>{r.reason}</span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {/* TAB 3: KNOWLEDGE & MCP */}
      {activeTab === 'knowledge' && (
        <div className={styles.section}>
          <div className={styles.card}>
            <div className={styles.cardHeader}>
              <div>
                <h2 className={styles.sectionTitle}>Connected Project MCP Servers</h2>
                <p className={styles.cardDesc}>
                  Workflows in {project} can ground Q&amp;A and verification against any enabled MCP server configured for this project.
                </p>
              </div>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => navigate('/mcp-servers')}
                data-testid="knowledge-manage-mcp-btn"
              >
                <Server size={14} /> Manage MCP Servers
              </button>
            </div>
            {(knowledgeQuery.data?.mcpServers.length ?? 0) === 0 ? (
              <div className={styles.fieldGroupHint}>
                No MCP servers connected for {project} yet.
              </div>
            ) : (
              <div className={styles.pillRow}>
                {knowledgeQuery.data?.mcpServers.map((srv) => (
                  <span
                    key={srv.id}
                    className={`${styles.pill} ${srv.status === 'connected' ? styles.pillSuccess : ''}`}
                  >
                    <Server size={12} /> {srv.name} ({srv.provider} · {srv.toolCount} tools)
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className={styles.knowledgeLayout}>
            <div className={styles.card}>
              <h3 className={styles.cardTitle}>
                <BookOpen size={15} /> Department Repository Knowledge
              </h3>
              {knowledgeQuery.isLoading ? (
                <div className={styles.fieldGroupHint}>Loading repository tree...</div>
              ) : (knowledgeQuery.data?.folders.length ?? 0) === 0 ? (
                <div className={styles.fieldGroupHint}>
                  No files discovered in the configured skill repository for {project}.
                </div>
              ) : (
                knowledgeQuery.data?.folders.map((folder) => (
                  <div key={folder.folder} className={styles.section}>
                    <div className={styles.eyebrow}>{folder.label}</div>
                    {folder.files.map((file) => (
                      <button
                        key={file.path}
                        type="button"
                        className={`${styles.fileButton} ${
                          selectedKnowledgePath === file.path ? styles.fileButtonActive : ''
                        }`}
                        onClick={() => setSelectedKnowledgePath(file.path)}
                        data-testid={`knowledge-file-${file.path}`}
                      >
                        {file.path}
                      </button>
                    ))}
                  </div>
                ))
              )}
            </div>

            <div className={styles.card}>
              <h3 className={styles.cardTitle}>
                {selectedKnowledgePath || 'Select a repository file to inspect'}
              </h3>
              {!selectedKnowledgePath ? (
                <div className={styles.emptyState}>
                  Click any skill, rule, check pattern, context doc, or Promptfoo suite on the left to preview its live contents from the department repository.
                </div>
              ) : knowledgeFileQuery.isLoading ? (
                <div className={styles.emptyState}>Loading file...</div>
              ) : knowledgeFileQuery.data?.binary ? (
                <div className={styles.emptyState}>
                  Binary template file ({selectedKnowledgePath}) — used directly by export steps.
                </div>
              ) : (
                <div className={styles.sourcePageText} data-testid="knowledge-file-preview">
                  {knowledgeFileQuery.data?.content || 'Empty file.'}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modals */}
      {workflowModalOpen && (
        // data-testid-exempt — modal owns its internal form data-testid
        <LearningHarnessWorkflowModal
          project={project}
          playbooks={availablePlaybooks}
          initialWorkflow={editingWorkflow}
          saving={createWorkflowMutation.isPending || updateWorkflowMutation.isPending}
          error={
            createWorkflowMutation.error?.message ?? updateWorkflowMutation.error?.message ?? null
          }
          onClose={() => {
            setWorkflowModalOpen(false);
            setEditingWorkflow(null);
          }}
          onSave={handleSaveWorkflow}
        />
      )}

      {launchingWorkflow && (
        // data-testid-exempt — modal owns its internal form data-testid
        <LearningHarnessRunModal
          project={project}
          workflow={launchingWorkflow}
          launching={launchWorkflowMutation.isPending}
          onClose={() => setLaunchingWorkflow(null)}
          onLaunch={handleLaunchWorkflow}
        />
      )}
    </div>
  );
};
