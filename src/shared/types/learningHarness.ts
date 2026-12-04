/**
 * Shared types for the multi-department Learning Harness module (`/learning-harness`).
 *
 * Designed to be 100% domain-agnostic across Proposals, Legal, Finance, HR, Clinical Ops,
 * and Engineering: supports Document Validation, Q&A & Reference Grounding, and Rubric /
 * Checklist Audit workflows sitting cleanly on top of Playbooks, Promptfoo, MCP Servers,
 * and Skill Learning.
 */

export const HARNESS_WORKFLOW_MODES = [
  'document-validation',
  'qa-grounding',
  'rubric-audit',
] as const;

export type HarnessWorkflowMode = (typeof HARNESS_WORKFLOW_MODES)[number];

export const HARNESS_WORKFLOW_MODE_META: Record<
  HarnessWorkflowMode,
  { label: string; shortLabel: string; description: string }
> = {
  'document-validation': {
    label: 'Document & Deliverable Validation',
    shortLabel: 'Document Validation',
    description:
      'Upload PDF, Word, or Excel files, verify extracted facts side-by-side against source pages, fill missing inputs, and export deliverables.',
  },
  'qa-grounding': {
    label: 'Q&A & Reference Grounding',
    shortLabel: 'Q&A Grounding',
    description:
      'Answer recurring questions grounded in repository policies, rules, and connected MCP servers; capture corrections as golden training pairs.',
  },
  'rubric-audit': {
    label: 'Rubric & Checklist Audit',
    shortLabel: 'Rubric Audit',
    description:
      'Evaluate documents or records against a structured scorecard or compliance checklist with citations, reason codes, and Promptfoo grading.',
  },
};

export const HARNESS_CORRECTION_ACTIONS = [
  'confirmed',
  'edited',
  'filled',
  'flagged_wrong',
  'missing_context',
] as const;

export type HarnessCorrectionAction = (typeof HARNESS_CORRECTION_ACTIONS)[number];

export const HARNESS_REASON_CODES = [
  { code: 'wrong_citation', label: 'Wrong page / source' },
  { code: 'outdated_rule', label: 'Outdated rule' },
  { code: 'missing_company_doc', label: 'Missing internal doc' },
  { code: 'wrong_lookup_value', label: 'Wrong option / rubric value' },
  { code: 'nuance_tone', label: 'Nuance / wording' },
  { code: 'false_positive', label: 'False positive' },
  { code: 'other', label: 'Other' },
] as const;

export type HarnessReasonCode = (typeof HARNESS_REASON_CODES)[number]['code'];

export type HarnessConfidence = 'high' | 'medium' | 'low';

export type HarnessFieldOrigin = 'found' | 'missing_from_source';

export type HarnessCitationSourceType =
  | 'uploaded-document'
  | 'repo-file'
  | 'mcp-reference';

export interface HarnessCitation {
  sourceType: HarnessCitationSourceType;
  matchQuality?: 'exact' | 'possible' | 'page-only';
  /** Uploaded source document reference (from ingest-documents). */
  fileIndex?: number;
  fileName?: string;
  pageNum?: number;
  sheetName?: string;
  /** Repository file reference (skills, .cursor/rules, context, checks). */
  repoPath?: string;
  /** Connected MCP server reference (e.g. Responsive, RecruitCare, ServiceNow). */
  mcpServerId?: string;
  mcpServerName?: string;
  toolName?: string;
  recordLabel?: string;
  /** Human-readable section/clause label (e.g. "§6.41 Liquidated Damages"). */
  sectionRef?: string;
  /** Verbatim quote highlighted in the right-hand Source Evidence Viewer. */
  verbatimQuote?: string;
}

export interface HarnessExportTarget {
  deliverableId: string;
  sheet?: string;
  cell?: string;
  section?: string;
}

export interface HarnessReviewField {
  fieldKey: string;
  label: string;
  description?: string;
  /** 'found' = AI extracted from source; 'missing_from_source' = user must supply. */
  origin: HarnessFieldOrigin;
  value: string | number | boolean | null;
  inputType: 'text' | 'textarea' | 'select' | 'number' | 'boolean';
  options?: string[];
  confidence?: HarnessConfidence;
  citation?: HarnessCitation;
  exportTarget?: HarnessExportTarget;
  skillPath?: string;
}

export interface HarnessDocumentSection {
  sectionId: string;
  heading: string;
  summary?: string;
  fields: HarnessReviewField[];
}

export interface HarnessDocumentView {
  viewId: string;
  kind: 'document';
  title: string;
  subtitle?: string;
  sections: HarnessDocumentSection[];
}

export interface HarnessSheetRow {
  rowId: string;
  category: string;
  prompt: string;
  field: HarnessReviewField;
  weight?: number | string;
  notes?: string;
}

export interface HarnessSheetView {
  viewId: string;
  kind: 'sheet';
  title: string;
  subtitle?: string;
  templatePath?: string;
  rows: HarnessSheetRow[];
}

export interface HarnessFindingItem {
  findingId: string;
  category: string;
  title: string;
  detail: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  status: 'pass' | 'fail' | 'warning' | 'info';
  origin: HarnessFieldOrigin;
  confidence?: HarnessConfidence;
  citation?: HarnessCitation;
  skillPath?: string;
}

export interface HarnessFindingsView {
  viewId: string;
  kind: 'findings';
  title: string;
  subtitle?: string;
  items: HarnessFindingItem[];
}

export interface HarnessFindingDecision {
  viewId: string;
  findingId: string;
  verdict: 'supported' | 'unsupported' | 'uncertain';
  reason?: 'wrong-passage' | 'wrong-conclusion';
  note?: string;
}

export interface HarnessMissedFinding {
  title: string;
  severity: HarnessFindingItem['severity'];
  citation: HarnessCitation;
}

export interface HarnessFindingFeedback {
  findingDecisions?: HarnessFindingDecision[];
  missedFindings?: HarnessMissedFinding[];
}

export interface HarnessQaItem {
  qaId: string;
  category: string;
  question: string;
  answer: string;
  origin: HarnessFieldOrigin;
  confidence?: HarnessConfidence;
  citation?: HarnessCitation;
  skillPath?: string;
}

export interface HarnessQaView {
  viewId: string;
  kind: 'qa';
  title: string;
  subtitle?: string;
  items: HarnessQaItem[];
}

export type HarnessReviewView =
  | HarnessDocumentView
  | HarnessSheetView
  | HarnessFindingsView
  | HarnessQaView;

export interface HarnessSourceFileMeta {
  fileIndex: number;
  fileName: string;
  mimeType: string;
  totalPages: number;
  scannedCandidateCount?: number;
  path?: string;
}

export interface HarnessReviewPackageV1 {
  schemaVersion: 'review_package@1';
  title: string;
  summaryTitle?: string;
  summaryMarkdown: string;
  sourceFiles: HarnessSourceFileMeta[];
  views: HarnessReviewView[];
}

export const HARNESS_PROMPTFOO_ASSERTION_TYPES = [
  'required-citations',
  'allowed-options',
  'no-uncited-critical',
  'contains',
  'not-contains',
  'regex',
  'not-regex',
  'llm-rubric',
] as const;

export type HarnessPromptfooAssertionType =
  (typeof HARNESS_PROMPTFOO_ASSERTION_TYPES)[number];

export interface HarnessPromptfooAssertion {
  id: string;
  description: string;
  type: HarnessPromptfooAssertionType;
  /** Pattern, literal substring, or rubric prompt (not needed for structural checks). */
  value?: string;
  /** Optional target view kind or fieldKey scope. */
  target?: string;
}

export interface HarnessReviewBlueprintField {
  fieldKey: string;
  label: string;
  section: string;
  inputType: 'text' | 'textarea' | 'select' | 'number' | 'boolean';
  options?: string[];
  exportTarget?: HarnessExportTarget;
  defaultMissingPrompt?: string;
}

export interface HarnessReviewBlueprint {
  defaultViewKind: 'document' | 'sheet' | 'findings' | 'qa';
  deliverableTitle?: string;
  findingsTitle?: string;
  summaryTitle?: string;
  templatePath?: string;
  fields: HarnessReviewBlueprintField[];
}

export interface HarnessWorkflowRecord {
  id: string;
  project: string;
  name: string;
  description: string | null;
  mode: HarnessWorkflowMode;
  playbookDefinitionId: string | null;
  skillPath: string | null;
  repoContextPaths: string[];
  mcpServerIds: string[];
  promptfooSuitePath: string | null;
  promptfooAssertions: HarnessPromptfooAssertion[];
  reviewBlueprint: HarnessReviewBlueprint | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface HarnessWorkflowInput {
  project: string;
  name: string;
  description?: string | null;
  mode: HarnessWorkflowMode;
  playbookDefinitionId?: string | null;
  skillPath?: string | null;
  repoContextPaths?: string[];
  mcpServerIds?: string[];
  promptfooSuitePath?: string | null;
  promptfooAssertions?: HarnessPromptfooAssertion[];
  reviewBlueprint?: HarnessReviewBlueprint | null;
}

export interface HarnessFieldCorrectionInput {
  viewId: string;
  fieldKey: string;
  label: string;
  origin: HarnessFieldOrigin;
  aiValue: unknown;
  humanValue: unknown;
  action: HarnessCorrectionAction;
  reasonCode?: string | null;
  reasonNote?: string | null;
  confidence?: HarnessConfidence | null;
  citation?: HarnessCitation | null;
  skillPath?: string | null;
}

export interface HarnessFieldCorrectionRecord extends HarnessFieldCorrectionInput {
  id: string;
  reviewId: string;
  createdBy: string;
  createdAt: string;
}

export interface HarnessPromptfooCheckResult {
  id: string;
  description: string;
  type: HarnessPromptfooAssertionType;
  passed: boolean;
  reason?: string;
}

export interface HarnessPromptfooSummary {
  engine: 'promptfoo';
  suiteRef: string;
  totalChecks: number;
  passedChecks: number;
  passRate: number;
  evaluatedAt: string;
  checks: HarnessPromptfooCheckResult[];
}

export interface HarnessReviewRecord {
  id: string;
  project: string;
  workflowId: string | null;
  playbookRunId: string | null;
  gateStepRunId: string | null;
  title: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewPackage: HarnessReviewPackageV1;
  finalizedPayload: (Record<string, unknown> & HarnessFindingFeedback) | null;
  promptfooSummary: HarnessPromptfooSummary | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
  corrections: HarnessFieldCorrectionRecord[];
}

export interface HarnessTrainingExampleRecord {
  id: string;
  project: string;
  workflowId: string | null;
  sourceReviewId: string | null;
  mode: HarnessWorkflowMode;
  title: string;
  inputSummary: string;
  inputPayload: Record<string, unknown>;
  expectedOutput: Record<string, unknown>;
  referenceCitations: HarnessCitation[];
  assertions: HarnessPromptfooAssertion[];
  tags: string[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface HarnessTrainingExampleInput {
  project: string;
  workflowId?: string | null;
  sourceReviewId?: string | null;
  mode: HarnessWorkflowMode;
  title: string;
  inputSummary: string;
  inputPayload?: Record<string, unknown>;
  expectedOutput: Record<string, unknown>;
  referenceCitations?: HarnessCitation[];
  assertions?: HarnessPromptfooAssertion[];
  tags?: string[];
}

export interface HarnessEvalRunRecord {
  id: string;
  project: string;
  workflowId: string | null;
  reviewId: string | null;
  engine: 'promptfoo';
  suiteRef: string;
  status: 'passed' | 'failed';
  totalChecks: number;
  passedChecks: number;
  passRate: number;
  results: HarnessPromptfooCheckResult[];
  triggeredBy: string;
  createdAt: string;
}

export interface HarnessRunQueueItem {
  runId: string;
  definitionId: string;
  definitionName: string;
  workflowId: string | null;
  workflowName: string | null;
  status: string;
  startedAt: string;
  completedAt: string | null;
  hasPendingGate: boolean;
  gateStepRunId: string | null;
  reviewId: string | null;
  reviewStatus: 'pending' | 'approved' | 'rejected' | null;
  missingInputCount: number;
  foundItemCount: number;
  exportedArtifacts: Array<{
    stepRunId: string;
    stepId: string;
    fileName: string;
    format: 'docx' | 'xlsx';
    sizeBytes?: number;
  }>;
}

export interface HarnessQualityMetrics {
  totalReviews: number;
  approvedReviews: number;
  totalDecisions: number;
  uneditedAcceptanceRate: number | null;
  latestPromptfooPassRate: number | null;
  trainingExampleCount: number;
  topReasonCodes: Array<{ reasonCode: string; count: number }>;
}

export interface HarnessOverviewResponse {
  project: string;
  workflows: HarnessWorkflowRecord[];
  availablePlaybooks: Array<{
    definitionId: string;
    name: string;
    description: string | null;
    hasIngestDocuments: boolean;
    publishedVersionNumber: number;
  }>;
  connectedMcpServers: Array<{
    id: string;
    name: string;
    provider: string;
    status: string;
    toolCount: number;
  }>;
  runs: HarnessRunQueueItem[];
  trainingExamples: HarnessTrainingExampleRecord[];
  recentEvalRuns: HarnessEvalRunRecord[];
  metrics: HarnessQualityMetrics;
  repoSummary: {
    configured: boolean;
    provider: string | null;
    repo: string | null;
    branch: string | null;
  };
}

export interface HarnessSourcePageEntry {
  file: string;
  pageNum: number;
  charCount: number;
  scannedCandidate: boolean;
  text: string;
}

export interface HarnessSourcePagesResponse {
  runId: string;
  files: HarnessSourceFileMeta[];
  totalPages: number;
  pages: HarnessSourcePageEntry[];
}

export interface HarnessKnowledgeFileEntry {
  path: string;
  name: string;
  folder: string;
  isFolder: boolean;
}

export interface HarnessKnowledgeResponse {
  project: string;
  configured: boolean;
  provider: string | null;
  repo: string | null;
  branch: string | null;
  folders: Array<{
    folder: string;
    label: string;
    files: HarnessKnowledgeFileEntry[];
  }>;
  mcpServers: Array<{
    id: string;
    name: string;
    provider: string;
    status: string;
    toolCount: number;
  }>;
}
