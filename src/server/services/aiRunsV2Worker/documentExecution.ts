import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ExecutionSnapshot } from '../../../shared/types/agentRunLifecycle';
import {
  documentWorkflowRequiresRepository,
  documentWorkflowResultFile,
  isAiRunV2DocumentSpecification,
  INCIDENT_TRIAGE_RESULT_FILE,
  OBSERVABILITY_PO_DIGEST_RESULT_FILE,
  SKILL_LEARNING_RESULT_FILE,
  type AiRunV2DocumentSpecification,
} from '../../../shared/types/aiRunV2DocumentSpec';
import {
  JUDGE_APPENDIX_FILE,
  JUDGE_RESULT_FILE,
} from '../../../shared/types/aiRunV2EvaluationSpec';
import type { BackgroundWorkflowClass } from '../../../shared/types/backgroundWorkflow';
import type { RepoReader } from '../../../shared/types/repoReader';
import {
  computeTurnCostFromSdkUsage,
  CursorExecutionWaitError,
  executeCursorExecutionCore,
  type CursorExecutionResult,
} from '../cursorExecutionCore';
import { ensureInsightsAzureLogin } from '../aiRunsWorker/azureCliSession';
import {
  createLocalCursorExecution,
  playbookAgentNeedsAzureCli,
  type WorkerCursorExecution,
} from '../aiRunsWorker/cursorExecution';
import {
  RepoServiceReader,
  resolveRepoReadServiceUrl,
} from '../repoRead/repoServiceReader';
import { checkJudgeOutput } from '../workflowEvaluationJudgeOutput';
import type { ArtifactFile } from './artifactUploader';
import { isTransientCursorConnectionError } from './transientCursorError';
import type { ExecuteWorkload, ExecutionOutcome } from './worker';

const OUTPUT_DIRECTORY_PARTS = ['.ai-pilot', 'output'] as const;
const ARTIFACT_OUTPUT_PREFIX = 'output/';
/** One retry for a dropped Cursor connection; any other failure ends the run. */
const MAX_CURSOR_ATTEMPTS = 2;
const CURSOR_RETRY_DETAIL = 'Retrying after the Cursor connection dropped';

type CreateExecution = (
  snapshot: Readonly<ExecutionSnapshot>,
  checkout?: RepoReader,
  signal?: AbortSignal,
) => Promise<WorkerCursorExecution>;

export type DocumentExecutionDependencies = Readonly<{
  openRepository?: (
    specification: AiRunV2DocumentSpecification,
    signal?: AbortSignal,
  ) => Promise<RepoReader>;
  createExecution?: CreateExecution;
  /** Signs `az` in before a step that queries Azure. Tests pass a stub. */
  signInAzure?: () => Promise<void>;
  tempRoot?: string;
  now?: () => number;
}>;

function isExpectedOutputPath(
  workflowClass: BackgroundWorkflowClass,
  relativePath: string,
): boolean {
  if (relativePath.includes('\\') || relativePath.split('/').includes('..')) {
    return false;
  }
  const segments = relativePath.split('/');
  const name = segments[segments.length - 1] ?? '';
  switch (workflowClass) {
    case 'prd':
      return (
        name === 'PRD.md'
        || /\.prd\.md$/i.test(name)
        || /\.backlog\.json$/i.test(name)
      );
    case 'adr':
      if (segments.length !== 1) return false;
      return /\.adr\.md$/i.test(name);
    case 'design-doc':
      if (
        segments.length > 2
        || (
          segments.length === 2
          && !/^[^/]+-design-spec$/i.test(segments[0])
        )
      ) {
        return false;
      }
      return (
        /[-.]design\.md$/i.test(name)
        || /[-.]tech-spec\.md$/i.test(name)
        || /[-.]assumptions\.md$/i.test(name)
      );
    case 'validation':
    case 'playbook-step':
      if (segments.length !== 1) return false;
      return (
        name === 'review-scorecard.json'
        || name === 'review-scorecard.md'
      );
    case 'test-cases':
      if (segments.length !== 1) return false;
      return (
        /\.test-cases\.json$/i.test(name)
        || /\.test-cases\.md$/i.test(name)
        || /\.backlog\.json$/i.test(name)
        || /\.case\.json$/i.test(name)
      );
    case 'walkthrough-smart-tagging':
      if (segments.length !== 1) return false;
      return name === 'walkthrough-anchor-smart-tagging.json';
    case 'evaluation-judge':
      if (segments.length !== 1) return false;
      return name === JUDGE_RESULT_FILE || name === JUDGE_APPENDIX_FILE;
    case 'evaluation-promptfoo':
      // The Promptfoo executor writes its own files; no agent output is collected.
      return false;
    case 'skill-learning':
      return segments.length === 1 && name === SKILL_LEARNING_RESULT_FILE;
    case 'observability-po-digest':
      return segments.length === 1 && name === OBSERVABILITY_PO_DIGEST_RESULT_FILE;
    case 'incident-triage':
      return segments.length === 1 && name === INCIDENT_TRIAGE_RESULT_FILE;
    default: {
      const unhandled: never = workflowClass;
      throw new Error(`Unsupported document workflow: ${String(unhandled)}`);
    }
  }
}

function assertSingleMatch(
  names: readonly string[],
  pattern: RegExp,
  label: string,
): void {
  if (names.filter((name) => pattern.test(name)).length !== 1) {
    throw new Error(`Document workflow did not produce exactly one ${label}`);
  }
}

function designStem(name: string, suffix: RegExp): string | null {
  const match = suffix.exec(name);
  return match?.[1]?.toLowerCase() ?? null;
}

function assertCompleteDesignTriplets(names: readonly string[]): void {
  const designs = new Set(
    names
      .map((name) => designStem(name, /^(.*?)[-.]design\.md$/i))
      .filter((value): value is string => value !== null),
  );
  const techSpecs = new Set(
    names
      .map((name) => designStem(name, /^(.*?)[-.]tech-spec\.md$/i))
      .filter((value): value is string => value !== null),
  );
  const assumptions = new Set(
    names
      .map((name) => designStem(name, /^(.*?)[-.]assumptions\.md$/i))
      .filter((value): value is string => value !== null),
  );
  if (
    designs.size === 0
    || designs.size !== techSpecs.size
    || designs.size !== assumptions.size
    || [...designs].some(
      (stem) => !techSpecs.has(stem) || !assumptions.has(stem),
    )
  ) {
    throw new Error(
      'Document workflow did not produce complete design-doc output triplets',
    );
  }
}

function assertExpectedOutputSet(
  workflowClass: BackgroundWorkflowClass,
  names: readonly string[],
): void {
  switch (workflowClass) {
    case 'prd':
      assertSingleMatch(names, /(?:^PRD\.md$|\.prd\.md$)/i, 'PRD markdown');
      assertSingleMatch(names, /\.backlog\.json$/i, 'backlog JSON');
      return;
    case 'adr':
      assertSingleMatch(names, /\.adr\.md$/i, 'ADR markdown');
      return;
    case 'design-doc':
      assertCompleteDesignTriplets(names);
      return;
    case 'validation':
      if (
        names.length !== 2
        || !names.includes('review-scorecard.json')
        || !names.includes('review-scorecard.md')
      ) {
        throw new Error(
          'Document workflow did not produce both validation scorecard files',
        );
      }
      return;
    case 'test-cases':
      if (names.length === 1 && /\.case\.json$/i.test(names[0])) return;
      assertSingleMatch(names, /\.test-cases\.json$/i, 'test-case JSON');
      if (names.filter((name) => /\.test-cases\.md$/i.test(name)).length > 1) {
        throw new Error('Document workflow produced more than one test-case markdown');
      }
      assertSingleMatch(names, /\.backlog\.json$/i, 'patched backlog JSON');
      return;
    case 'walkthrough-smart-tagging':
      if (
        names.length !== 1
        || names[0] !== 'walkthrough-anchor-smart-tagging.json'
      ) {
        throw new Error(
          'Document workflow did not produce the smart-tagging JSON',
        );
      }
      return;
    case 'playbook-step':
      // The Playbook's ingest step owns a missing scorecard, as on the V1 path.
      return;
    case 'evaluation-judge':
      if (
        names.length !== 2
        || !names.includes(JUDGE_RESULT_FILE)
        || !names.includes(JUDGE_APPENDIX_FILE)
      ) {
        throw new Error('Document workflow did not produce both judge result files');
      }
      return;
    case 'evaluation-promptfoo':
      throw new Error('The document executor does not run Promptfoo suites');
    case 'skill-learning':
      if (names.length !== 1 || names[0] !== SKILL_LEARNING_RESULT_FILE) {
        throw new Error(`Document workflow did not produce ${SKILL_LEARNING_RESULT_FILE}`);
      }
      return;
    case 'observability-po-digest':
      if (names.length !== 1 || names[0] !== OBSERVABILITY_PO_DIGEST_RESULT_FILE) {
        throw new Error(`Document workflow did not produce ${OBSERVABILITY_PO_DIGEST_RESULT_FILE}`);
      }
      return;
    case 'incident-triage':
      if (names.length !== 1 || names[0] !== INCIDENT_TRIAGE_RESULT_FILE) {
        throw new Error(`Document workflow did not produce ${INCIDENT_TRIAGE_RESULT_FILE}`);
      }
      return;
    default: {
      const unhandled: never = workflowClass;
      throw new Error(`Unsupported document workflow: ${String(unhandled)}`);
    }
  }
}

function contentType(relativePath: string): string {
  if (/\.json$/i.test(relativePath)) return 'application/json';
  if (/\.md$/i.test(relativePath)) return 'text/markdown; charset=utf-8';
  return 'application/octet-stream';
}

async function listDocumentOutputPaths(
  outputDirectory: string,
  workflowClass: BackgroundWorkflowClass,
): Promise<string[]> {
  const found: string[] = [];

  async function visit(directory: string, relativeDirectory = ''): Promise<void> {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const relativePath = [relativeDirectory, entry.name]
        .filter(Boolean)
        .join('/');
      const target = path.join(directory, entry.name);
      const metadata = await fs.lstat(target);
      if (metadata.isSymbolicLink()) {
        throw new Error(`Refusing symbolic-link document output: ${relativePath}`);
      }
      if (metadata.isDirectory()) {
        if (
          workflowClass !== 'design-doc'
          || relativeDirectory
          || !/^[^/]+-design-spec$/i.test(entry.name)
        ) {
          throw new Error(`Refusing unexpected document output directory: ${relativePath}`);
        }
        await visit(target, relativePath);
        continue;
      }
      if (
        metadata.isFile()
        && isExpectedOutputPath(workflowClass, relativePath)
      ) {
        found.push(relativePath);
      }
    }
  }

  await visit(outputDirectory);
  return found.sort();
}

/**
 * A case rewrite writes one `.case.json` next to its PRD and backlog inputs,
 * which share the output folder, so only the case is returned.
 */
function caseRewriteOutputs(
  workflowClass: BackgroundWorkflowClass,
  names: string[],
): string[] {
  if (workflowClass !== 'test-cases') return names;
  const cases = names.filter((name) => /\.case\.json$/i.test(name));
  const fullSets = names.filter((name) => /\.test-cases\.json$/i.test(name));
  return cases.length === 1 && fullSets.length === 0 ? cases : names;
}

/**
 * Read only the named output contract. Inputs, repository data, `.git`, and
 * every unrelated workspace file remain local and are deleted with the attempt.
 */
export async function collectDocumentArtifacts(
  workspacePath: string,
  workflowClass: BackgroundWorkflowClass,
): Promise<ArtifactFile[]> {
  const outputDirectory = path.join(workspacePath, ...OUTPUT_DIRECTORY_PARTS);
  const outputPaths = caseRewriteOutputs(
    workflowClass,
    await listDocumentOutputPaths(outputDirectory, workflowClass),
  );
  assertExpectedOutputSet(workflowClass, outputPaths);

  const artifacts: ArtifactFile[] = [];
  for (const relativePath of outputPaths) {
    const target = path.join(outputDirectory, ...relativePath.split('/'));
    const metadata = await fs.lstat(target);
    if (
      metadata.isSymbolicLink()
      || !metadata.isFile()
      || metadata.nlink > 1
    ) {
      throw new Error(`Refusing non-regular document output: ${relativePath}`);
    }
    artifacts.push({
      path: `${ARTIFACT_OUTPUT_PREFIX}${relativePath}`,
      content: await fs.readFile(target),
      contentType: contentType(relativePath),
    });
  }
  return artifacts;
}

function assertResultMatchesSchema(
  files: readonly ArtifactFile[],
  resultFile: string,
  outputSchema: Record<string, unknown> | undefined,
): void {
  if (!outputSchema) {
    throw new Error('Specification has no output schema');
  }
  const result = files.find((file) => file.path === `${ARTIFACT_OUTPUT_PREFIX}${resultFile}`);
  if (!result) {
    throw new Error(`The agent did not write ${resultFile}`);
  }
  const check = checkJudgeOutput(result.content.toString(), outputSchema);
  if (!check.ok) {
    throw new Error(`${resultFile} does not match the output schema: ${check.errors.join('; ')}`);
  }
}

async function prepareDocumentWorkspace(
  specification: AiRunV2DocumentSpecification,
  tempRoot: string,
  signal: AbortSignal,
): Promise<string> {
  if (signal.aborted) throw abortError();
  const workspacePath = await fs.mkdtemp(
    path.join(tempRoot, 'apex-document-attempt-'),
  );
  try {
    await fs.mkdir(
      path.join(workspacePath, ...OUTPUT_DIRECTORY_PARTS),
      { recursive: true },
    );
    if (signal.aborted) throw abortError();
    const frozenSkillPath = path.join(
      workspacePath,
      '.cursor',
      'frozen-skill',
      'SKILL.md',
    );
    await fs.mkdir(path.dirname(frozenSkillPath), { recursive: true });
    await fs.writeFile(frozenSkillPath, specification.skillContent, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
    for (const companion of specification.skillCompanions ?? []) {
      await fs.writeFile(
        path.join(path.dirname(frozenSkillPath), companion.path),
        companion.content,
        { encoding: 'utf8', flag: 'wx', mode: 0o600 },
      );
    }
    if (signal.aborted) throw abortError();
    await writeScratchInputs(specification, workspacePath, signal);
    if (signal.aborted) throw abortError();
    return workspacePath;
  } catch (error) {
    await fs.rm(workspacePath, { recursive: true, force: true });
    throw error;
  }
}

async function writeScratchInputs(
  specification: AiRunV2DocumentSpecification,
  workspacePath: string,
  signal: AbortSignal,
): Promise<void> {
  for (const input of specification.scratchInputs) {
    if (signal.aborted) throw abortError();
    const target = path.resolve(workspacePath, ...input.path.split('/'));
    const relative = path.relative(workspacePath, target);
    if (
      relative === '..'
      || relative.startsWith(`..${path.sep}`)
      || path.isAbsolute(relative)
    ) {
      throw new Error(`Scratch input escaped the attempt workspace: ${input.path}`);
    }
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, input.content, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
  }
}

/**
 * Return the workspace to its pre-run state before a retry. Some workflows
 * place scratch inputs under the output directory (test cases read and patch
 * the PRD and backlog there), so the inputs are rewritten from the
 * specification, not just the output cleared.
 */
async function resetDocumentWorkspace(
  specification: AiRunV2DocumentSpecification,
  workspacePath: string,
  signal: AbortSignal,
): Promise<void> {
  const outputDirectory = path.join(workspacePath, ...OUTPUT_DIRECTORY_PARTS);
  await fs.rm(outputDirectory, { recursive: true, force: true });
  for (const input of specification.scratchInputs) {
    await fs.rm(path.resolve(workspacePath, ...input.path.split('/')), {
      recursive: true,
      force: true,
    });
  }
  await fs.mkdir(outputDirectory, { recursive: true });
  await writeScratchInputs(specification, workspacePath, signal);
}

async function openDocumentRepository(
  specification: AiRunV2DocumentSpecification,
  signal?: AbortSignal,
): Promise<RepoReader> {
  const identity = {
    provider: specification.provider as 'ado' | 'github',
    project: specification.projectId,
    repo: specification.repository as string,
    sha: specification.groundedSha as string,
  };

  const serviceUrl = resolveRepoReadServiceUrl();
  if (serviceUrl) {
    const reader = new RepoServiceReader({
      identity,
      baseUrl: serviceUrl,
      signal,
    });
    await raceOperation(reader.listDir(''), signal);
    return reader;
  }

  throw new Error(
    'The document worker has no worker-visible repository reader for the pinned SHA',
  );
}

function executionSnapshot(
  specification: AiRunV2DocumentSpecification,
  workspacePath: string,
): ExecutionSnapshot {
  const prompt = [
    specification.prompt,
    '',
    '# Frozen execution skill',
    `Source path: ${specification.skillPath}`,
    `SHA-256: ${specification.skillSha256}`,
    '',
    specification.skillContent,
    '',
    'The skill above is the immutable version selected for this run. Follow it exactly and do not load another version.',
    ...(specification.skillCompanions ?? []).flatMap((companion) => [
      '',
      `# Companion file: ${companion.path}`,
      'This file is also written next to the frozen SKILL.md.',
      companion.content,
    ]),
  ].join('\n');
  return {
    prompt,
    model: specification.model,
    ...(specification.effort === null
      ? {}
      : { effort: specification.effort }),
    ...(specification.modelParams !== undefined
      ? { modelParams: specification.modelParams }
      : {}),
    workspaceRef: workspacePath,
    ...(specification.groundedSha
      ? { groundedSha: specification.groundedSha }
      : {}),
    ...(specification.repository
      ? { repository: specification.repository }
      : {}),
    ...(specification.provider ? { provider: specification.provider } : {}),
    workflowClass: specification.workflowClass,
    skillPath: specification.skillPath,
    skillContent: specification.skillContent,
    skillSha256: specification.skillSha256,
    projectId: specification.projectId,
    threadId: specification.threadId,
    ...(specification.playbookAgentPolicy
      ? { playbookAgentPolicy: specification.playbookAgentPolicy }
      : {}),
  };
}

function isSuccessfulWait(result: CursorExecutionResult): boolean {
  return (
    result.waitResult.status === 'finished'
    || result.waitResult.status === 'completed'
    || result.waitResult.status === 'success'
  );
}

const MAX_WAIT_FAILURE_DETAIL = 300;

/** Cursor's own reason, such as "Model Blocked", so the failed run names it. */
function describeWaitFailure(result: CursorExecutionResult): string {
  const { status, error } = result.waitResult;
  const message =
    error && typeof error === 'object' && 'message' in error
      ? String((error as { message: unknown }).message)
      : typeof error === 'string'
        ? error
        : '';
  const detail = message.trim().replace(/\s+/g, ' ') || `status ${status || 'unknown'}`;
  return detail.length > MAX_WAIT_FAILURE_DETAIL
    ? `${detail.slice(0, MAX_WAIT_FAILURE_DETAIL)}…`
    : detail;
}

function abortError(): Error {
  const error = new Error('Document execution aborted');
  error.name = 'AbortError';
  return error;
}

async function raceOperation<T>(
  operation: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return operation;
  if (signal.aborted) throw abortError();
  let rejectAbort!: (error: Error) => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const onAbort = (): void => rejectAbort(abortError());
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await Promise.race([operation, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

async function executeWithAbort(
  execution: WorkerCursorExecution,
  run: () => Promise<CursorExecutionResult>,
  signal: AbortSignal,
): Promise<CursorExecutionResult> {
  if (signal.aborted) throw abortError();

  let rejectAbort!: (error: Error) => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const onAbort = (): void => {
    void execution.run.cancel?.().catch(() => undefined);
    rejectAbort(abortError());
  };
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await Promise.race([run(), aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export function createDocumentExecute(
  dependencies: DocumentExecutionDependencies = {},
): ExecuteWorkload {
  const openRepository =
    dependencies.openRepository ?? openDocumentRepository;
  const createExecution =
    dependencies.createExecution ?? createLocalCursorExecution;
  const signInAzure = dependencies.signInAzure ?? ensureInsightsAzureLogin;
  const tempRoot = dependencies.tempRoot ?? os.tmpdir();
  const now = dependencies.now ?? Date.now;

  return async ({
    specification: unknownSpecification,
    command,
    checkpoints,
    signal,
  }): Promise<ExecutionOutcome> => {
    if (!isAiRunV2DocumentSpecification(unknownSpecification)) {
      throw new Error('Command referenced an invalid document specification');
    }
    const actualSkillSha = createHash('sha256')
      .update(unknownSpecification.skillContent)
      .digest('hex');
    if (actualSkillSha !== unknownSpecification.skillSha256.toLowerCase()) {
      throw new Error('Command referenced document skill content with a mismatched hash');
    }
    if (
      unknownSpecification.playbookAgentPolicy
      && actualSkillSha !== unknownSpecification.playbookAgentPolicy.skill.sha256.toLowerCase()
    ) {
      throw new Error('Command referenced a Playbook policy for different skill content');
    }
    if (command.workloadLane !== 'document') {
      throw new Error('Document worker received a non-document command');
    }
    if (signal.aborted) throw abortError();

    const specification = unknownSpecification;
    const startedAt = now();
    await raceOperation(
      checkpoints.publishProgress('workspace', 'preparing'),
      signal,
    );
    const workspacePath = await prepareDocumentWorkspace(
      specification,
      tempRoot,
      signal,
    );
    let execution: WorkerCursorExecution | undefined;
    try {
      const snapshot = executionSnapshot(specification, workspacePath);
      // A Playbook step is scratch-only unless its policy asked for the pinned
      // repository. The investigation skill does, and without the reader the
      // agent has no get_skill_file, list_repo_dir, or search_repo_code.
      const readsPinnedRepository = documentWorkflowRequiresRepository(
        specification.workflowClass,
      ) || (
        specification.workflowClass === 'playbook-step'
        && specification.playbookAgentPolicy?.localAgent.customTools === 'native-read-only'
        && Boolean(specification.groundedSha && specification.repository && specification.provider)
      );
      const repository = readsPinnedRepository
        ? await raceOperation(openRepository(specification, signal), signal)
        : undefined;
      if (playbookAgentNeedsAzureCli(snapshot)) {
        await raceOperation(signInAzure(), signal);
      }
      if (signal.aborted) throw abortError();

      await raceOperation(
        checkpoints.publishProgress('workspace', 'ready'),
        signal,
      );
      let sequence = 0;
      const runCursor = (active: WorkerCursorExecution) =>
        executeWithAbort(
          active,
          () =>
            executeCursorExecutionCore({
              snapshot,
              run: active.run,
              context: {
                runId: command.runId,
                sourceInstance: 'ai-runs-v2-document-worker',
              },
              sink: {
                publish: (_event, envelope) => checkpoints.publishActivity?.(envelope)
                  ?? checkpoints.publishProgress(
                    envelope.phase,
                    envelope.status,
                    envelope.detail,
                  ),
              },
              hooks: {
                beforeStreamEvent: () => {
                  if (signal.aborted) throw abortError();
                },
              },
              nextSequence: () => ++sequence,
            }),
          signal,
        );

      let result: CursorExecutionResult;
      for (let attempt = 1; ; attempt += 1) {
        if (attempt > 1) {
          console.warn(
            `[aiRunsV2Worker/document] Cursor connection dropped on attempt ${attempt - 1}/${MAX_CURSOR_ATTEMPTS} (runId=${command.runId}); retrying`,
          );
          await execution?.dispose().catch(() => undefined);
          execution = undefined;
          await resetDocumentWorkspace(specification, workspacePath, signal);
        }
        execution = await raceOperation(
          createExecution(snapshot, repository, signal),
          signal,
        );
        await raceOperation(
          attempt === 1
            ? checkpoints.publishProgress('execution', 'running')
            : checkpoints.publishProgress('execution', 'running', CURSOR_RETRY_DETAIL),
          signal,
        );

        const canRetry = (failure: unknown): boolean =>
          attempt < MAX_CURSOR_ATTEMPTS
          && !signal.aborted
          && isTransientCursorConnectionError(failure);

        let attemptResult: CursorExecutionResult;
        try {
          attemptResult = await runCursor(execution);
        } catch (error) {
          if (canRetry(error)) continue;
          throw error;
        }
        if (isSuccessfulWait(attemptResult)) {
          result = attemptResult;
          break;
        }
        if (canRetry(attemptResult.waitResult.error)) continue;
        throw new Error(
          `Cursor document execution did not finish successfully: ${describeWaitFailure(attemptResult)}`,
        );
      }

      await raceOperation(
        checkpoints.publishProgress('artifacts', 'collecting'),
        signal,
      );
      const files = await raceOperation(
        collectDocumentArtifacts(
          workspacePath,
          specification.workflowClass,
        ),
        signal,
      );
      const resultFile = documentWorkflowResultFile(specification.workflowClass);
      if (resultFile) {
        assertResultMatchesSchema(files, resultFile, specification.outputSchema);
      }
      const reply = result.text.trim();
      if (reply) {
        files.push({
          path: `${ARTIFACT_OUTPUT_PREFIX}agent-reply.md`,
          content: Buffer.from(reply, 'utf8'),
          contentType: 'text/markdown; charset=utf-8',
        });
      }
      const sdkUsage = await execution?.readUsage?.().catch(() => undefined);
      const { costUsd } = computeTurnCostFromSdkUsage(sdkUsage);
      const usageWithCost =
        result.usage || costUsd !== undefined
          ? {
              ...(result.usage ?? {
                inputTokens: 0,
                outputTokens: 0,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
              }),
              ...(costUsd !== undefined ? { costUsd } : {}),
            }
          : undefined;
      return {
        files,
        durationMs: Math.max(0, now() - startedAt),
        ...(result.text.trim() ? { detail: result.text.trim().slice(0, 500) } : {}),
        ...(usageWithCost ? { usage: usageWithCost } : {}),
      };
    } catch (error) {
      if (error instanceof CursorExecutionWaitError) {
        throw error;
      }
      throw error;
    } finally {
      if (signal.aborted) {
        await execution?.run.cancel?.().catch(() => undefined);
      }
      await execution?.dispose().catch(() => undefined);
      await fs.rm(workspacePath, { recursive: true, force: true });
    }
  };
}
