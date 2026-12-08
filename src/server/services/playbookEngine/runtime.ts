/**
 * The engine itself: loading it, translating an Apex graph into one of its workflows, and driving a
 * run through it.
 *
 * This file and `index.ts` are the only places Mastra may be named. Everything outside this
 * directory speaks Apex vocabulary, which is what keeps replacing the engine a change to one
 * directory rather than to every caller.
 *
 * The division of labour is the one the PRD sets out. Mastra decides **which step runs next** and
 * holds the mechanics of parking and waking a run. Apex writes every row: a step that Mastra drives
 * still begins, completes and fails through `playbookSteps`, because the status view, the
 * reconciliation sweep and the permission re-check read Apex's tables and nothing else.
 */
import { z } from 'zod';
import { buildEngineConfig } from './engineConfig';
import {
  beginStepRun,
  completeStepRunIfOpen,
  executeStep,
  failStepRun,
  failStepRunForHuman,
  parkIssueSetWithoutCheckpoint,
  PlaybookRunTerminatedError,
} from '../playbookSteps';
import {
  assertStepGateSatisfied,
  PlaybookGuardViolationError,
} from '../playbookGuardService';
import { isBranchStepType } from '../playbookSteps/registry';
import { executeIssueSetOnce, isIssueSet } from '../playbookSteps/issueSetExecution';
import { resolveRunStepConfig } from '../playbookStepBindings';
import {
  exposeForeachItem,
  iterationIndex,
  loopStepShouldSkip,
} from '../playbookLoopCursor';
import {
  PLAYBOOK_GUARD_LIMITS,
  type PlaybookGraph,
  type PlaybookGraphNode,
} from '../../../shared/types/playbook';

/**
 * Loads an engine package through the real module loader.
 *
 * Mastra ships CommonJS that reaches an ESM-only dependency (`@sindresorhus/slugify`). Node 22
 * permits that; Jest's module runtime does not, and it rewrites a literal `import()` into its own
 * `require` before the code ever runs.
 *
 * A function built by `new Function` is compiled by V8 at run time and never passes through a
 * transform, so the `import()` inside it is the genuine one in both environments. Under Jest this
 * additionally needs `--experimental-vm-modules`, which `npm run test:integration` sets.
 *
 * Keep this as the single way in. A plain `import`/`require` of Mastra anywhere in this directory
 * works in production and fails every integration suite, which is a slow and confusing way to find
 * out.
 */
const realImport = new Function(
  'specifier',
  /*
   * The trailing comment is not decoration. V8 caches compiled sources, and the cached entry
   * carries the dynamic-import callback of the realm that first compiled it. Under Jest that
   * realm is a test file's VM context, which is torn down when the file ends, so the second file
   * to compile this exact source inherits a callback into a dead context and every engine call in
   * it fails with "Test environment has been torn down" — a message that names neither Mastra nor
   * the import. Making the source unique per module evaluation gives each context its own
   * compilation. In production the module is evaluated once and this is a no-op.
   */
  `return import(specifier); // ${Date.now()}.${Math.random()}`
) as (specifier: string) => Promise<Record<string, unknown>>;

interface EngineModules {
  createWorkflow: (...args: unknown[]) => any;
  createStep: (...args: unknown[]) => any;
  Mastra: new (...args: unknown[]) => any;
  PostgresStore: new (...args: unknown[]) => any;
}

let modules: EngineModules | null = null;

/**
 * The resolved modules are cached, never the promise that produced them.
 *
 * That distinction is invisible in production and decisive under Jest. A cache can outlive the
 * VM context that filled it, and awaiting a promise built in a context that has since been torn
 * down throws "Test environment has been torn down" from somewhere that looks nothing like the
 * cause. Awaiting a plain value schedules its continuation in whichever context is running now,
 * so a cache of values is safe to cross that boundary and a cache of promises is not.
 *
 * Two callers racing here would import twice, which costs nothing: Node's module registry returns
 * the same objects, and the second assignment is identical to the first.
 */
async function loadModules(): Promise<EngineModules> {
  if (modules) return modules;

  /*
   * Sequential, not `Promise.all`. These three share a dependency graph, and importing them
   * concurrently lets Jest's ESM registry start linking a module that another import is already
   * part-way through, which surfaces as "request for './classic/external.js' is from a module not
   * been linked". Awaiting each in turn costs a few hundred milliseconds once per process.
   */
  const workflows = await realImport('@mastra/core/workflows');
  const core = await realImport('@mastra/core');
  const pg = await realImport('@mastra/pg');

  modules = {
    createWorkflow: workflows.createWorkflow as EngineModules['createWorkflow'],
    createStep: workflows.createStep as EngineModules['createStep'],
    Mastra: core.Mastra as EngineModules['Mastra'],
    PostgresStore: pg.PostgresStore as EngineModules['PostgresStore'],
  };
  return modules;
}

/**
 * One store for the process, because a store is a connection pool.
 *
 * `ENGINE_POOL_MAX` is declared against the database's connection budget and checked by the
 * conformance suite; building a store per operation would multiply that number by the request rate
 * and make the declared budget a fiction.
 */
let store: any = null;

/** Cached as a value rather than a promise, for the reason given on `loadModules`. */
async function loadStore(): Promise<any> {
  if (store) return store;

  const { PostgresStore } = await loadModules();
  const config = buildEngineConfig();

  const built = new PostgresStore({
    id: 'apex-playbook-engine',
    connectionString: process.env.DATABASE_URL,
    schemaName: config.schemaName,
    max: config.pool.max,
    disableInit: config.disableInit,
  });

  /*
   * The migration creates the schema and grants CREATE inside it; the tables are the engine's own
   * and it makes them here. Confinement is what the migration buys — not the absence of DDL — so
   * this creates 43 tables inside `playbook_engine` and none anywhere else.
   */
  await built.init();
  store = built;
  return store;
}

/**
 * Closes the engine's connection pool. Called when a process is shutting down, and by integration
 * suites before they drop their scratch database — an open pool holds sessions against it, and
 * `DROP DATABASE` will not run while anything is connected.
 *
 * The loaded modules are deliberately left alone. They are process-wide and hold nothing open.
 */
export async function closeEngineStore(): Promise<void> {
  const open = store;
  store = null;
  if (open?.close) await open.close();
}

function startNode(graph: PlaybookGraph): PlaybookGraphNode | undefined {
  if (graph.nodes.length === 0) return undefined;
  const hasInbound = new Set(graph.edges.map((edge) => edge.to));
  return graph.nodes.find((n) => !hasInbound.has(n.id)) ?? graph.nodes[0];
}

export function armWorkflowId(runId: string, armStartId: string): string {
  return `apex-playbook-${runId}-arm-${armStartId}`;
}

function armNeedsNesting(
  graph: PlaybookGraph,
  start: PlaybookGraphNode | undefined
): boolean {
  if (!start) return false;
  const outbound = graph.edges.filter((edge) => edge.from === start.id);
  if (isBranchStepType(start.stepType) && outbound.length > 0) return true;
  return outbound.length > 0;
}

/**
 * Mastra resume handle for an Apex node. A nested branch arm is `[armWorkflowId, stepId]`;
 * everything else is the node id so callers can keep speaking Apex vocabulary.
 */
export function engineResumeStep(
  graph: PlaybookGraph,
  runId: string,
  stepId: string
): string | string[] {
  const { baseId, index } = iterationIndex(stepId);
  const found = findResumePath(
    graph,
    runId,
    startNode(graph),
    baseId,
    [],
    new Set()
  );
  if (!found || found.length <= 1) return index > 0 ? stepId : baseId;
  if (index === 0) return found;
  return [...found.slice(0, -1), stepId];
}

function findResumePath(
  graph: PlaybookGraph,
  runId: string,
  start: PlaybookGraphNode | undefined,
  stepId: string,
  nestedWorkflowIds: string[],
  visited: Set<string>,
  stopBefore?: string
): string[] | null {
  let node = start;
  while (node && !visited.has(node.id)) {
    if (stopBefore && node.id === stopBefore) return null;
    const current = node;
    visited.add(current.id);
    if (current.id === stepId) return [...nestedWorkflowIds, current.id];
    const outbound = graph.edges.filter((edge) => edge.from === current.id);
    if (current.parallel && outbound.length > 1) {
      const arms = outbound.map((edge) =>
        armUntilJoin(
          graph,
          graph.nodes.find((candidate) => candidate.id === edge.to)
        )
      );
      const joinId = sharedJoinId(arms);
      const nestArms = arms.some((arm) => arm.nodes.length > 1);
      for (let index = 0; index < outbound.length; index += 1) {
        const edge = outbound[index];
        const target = graph.nodes.find(
          (candidate) => candidate.id === edge.to
        );
        const nested = nestArms
          ? [...nestedWorkflowIds, armWorkflowId(runId, edge.to)]
          : nestedWorkflowIds;
        const found = findResumePath(
          graph,
          runId,
          target,
          stepId,
          nested,
          new Set(visited),
          joinId
        );
        if (found) return found;
      }
      if (!joinId) return null;
      node = graph.nodes.find((candidate) => candidate.id === joinId);
      continue;
    }
    if (isBranchStepType(current.stepType) && outbound.length > 0) {
      for (const edge of outbound) {
        const target = graph.nodes.find((n) => n.id === edge.to);
        const nested = armNeedsNesting(graph, target)
          ? [...nestedWorkflowIds, armWorkflowId(runId, edge.to)]
          : nestedWorkflowIds;
        const found = findResumePath(
          graph,
          runId,
          target,
          stepId,
          nested,
          new Set(visited)
        );
        if (found) return found;
      }
      return null;
    }
    const next = outbound[0];
    node = next ? graph.nodes.find((n) => n.id === next.to) : undefined;
  }
  return null;
}

function staticMaxIterations(node: PlaybookGraphNode): number {
  const raw = node.config?.maxIterations;
  return typeof raw === 'number' && Number.isInteger(raw) && raw > 0 ? raw : 1;
}

/** Nodes from `start` up to, but not including, a join or a node with more than one inbound edge. */
function armUntilJoin(
  graph: PlaybookGraph,
  start: PlaybookGraphNode | undefined
): { nodes: PlaybookGraphNode[]; next: string | undefined } {
  const nodes: PlaybookGraphNode[] = [];
  let current = start;
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    const step = current;
    const outbound = graph.edges.filter((edge) => edge.from === step.id);
    if (outbound.length !== 1) {
      nodes.push(step);
      return { nodes, next: undefined };
    }
    const nextId = outbound[0].to;
    const next = graph.nodes.find((node) => node.id === nextId);
    const inbound = graph.edges.filter((edge) => edge.to === nextId);
    if (next?.stepType === 'join' || inbound.length > 1) {
      nodes.push(step);
      return { nodes, next: nextId };
    }
    nodes.push(step);
    seen.add(step.id);
    current = next;
  }
  return { nodes, next: undefined };
}

function sharedJoinId(
  arms: Array<{ next: string | undefined }>
): string | undefined {
  const joinId = arms[0]?.next;
  if (!joinId || !arms.every((arm) => arm.next === joinId)) return undefined;
  return joinId;
}

/**
 * The one step a foreach or until repeats. The step after it runs once, so a loop does not need a
 * join in order to continue.
 */
function linearLoopBody(
  graph: PlaybookGraph,
  startId: string
): { body: PlaybookGraphNode[]; after: PlaybookGraphNode | undefined } | null {
  const start = graph.nodes.find((node) => node.id === startId);
  if (!start || start.stepType === 'join') return null;
  const outbound = graph.edges.filter((edge) => edge.from === start.id);
  if (outbound.length > 1) return null;
  const next = outbound[0]
    ? graph.nodes.find((node) => node.id === outbound[0].to)
    : undefined;
  return { body: [start], after: next };
}

function unrolledLoop(
  graph: PlaybookGraph,
  node: PlaybookGraphNode
): {
  cap: number;
  body: PlaybookGraphNode[];
  after: PlaybookGraphNode | undefined;
} | null {
  if (node.stepType !== 'foreach' && node.stepType !== 'until') return null;
  const configured = staticMaxIterations(node);
  const cap = Math.min(configured, PLAYBOOK_GUARD_LIMITS.maxStepsPerRun);
  // A single foreach pass needs no copies. An until of one still checks after its body.
  if (node.stepType === 'foreach' && cap <= 1) return null;
  if (cap < 1) return null;
  const outbound = graph.edges.filter((edge) => edge.from === node.id);
  if (outbound.length !== 1) return null;
  const region = linearLoopBody(graph, outbound[0].to);
  if (!region || region.body.length === 0) return null;
  return { cap, body: region.body, after: region.after };
}

function engineUntilConfig(
  graph: PlaybookGraph,
  node: PlaybookGraphNode,
  engineStepId: string
): Record<string, unknown> {
  const config = { ...(node.config ?? {}) };
  if (node.stepType !== 'until' || !unrolledLoop(graph, node)) return config;
  config.iteration = iterationIndex(engineStepId).index;
  return config;
}

/**
 * Walks from `start`, chaining `.then` until a branch. An arm with later successors becomes a
 * nested workflow so those nodes are registered; a one-step arm stays a top-level step so resume
 * can still use the Apex node id.
 */
function chainWorkflow(
  workflow: any,
  start: PlaybookGraphNode | undefined,
  graph: PlaybookGraph,
  stepById: Map<string, unknown>,
  modules: EngineModules,
  runId: string,
  visited: Set<string>,
  stopBefore?: string
): any {
  let node = start;
  while (node && !visited.has(node.id)) {
    if (stopBefore && node.id === stopBefore) return workflow;
    const current = node;
    const loop = unrolledLoop(graph, current);
    visited.add(current.id);
    // An until check reads the body, so it runs after each pass rather than before the first one.
    if (!(loop && current.stepType === 'until')) {
      workflow = workflow.then(stepById.get(current.id));
    }
    const outbound = graph.edges.filter((edge) => edge.from === current.id);
    if (current.parallel && outbound.length > 1) {
      const arms = outbound.map((edge) =>
        armUntilJoin(
          graph,
          graph.nodes.find((candidate) => candidate.id === edge.to)
        )
      );
      const joinId = sharedJoinId(arms);
      const nestArms = arms.some((arm) => arm.nodes.length > 1);
      workflow = workflow.parallel(
        outbound.map((edge) => {
          const target = graph.nodes.find(
            (candidate) => candidate.id === edge.to
          );
          if (!nestArms || !target) return stepById.get(edge.to);
          const armVisited = new Set(visited);
          const nested = modules.createWorkflow({
            id: armWorkflowId(runId, edge.to),
            inputSchema: z.any(),
            outputSchema: z.any(),
          });
          const built = chainWorkflow(
            nested,
            target,
            graph,
            stepById,
            modules,
            runId,
            armVisited,
            joinId
          ).commit();
          for (const id of armVisited) visited.add(id);
          return built;
        })
      );
      if (!nestArms) {
        for (const arm of arms) {
          for (const step of arm.nodes) visited.add(step.id);
        }
      }
      if (joinId) {
        node = graph.nodes.find((candidate) => candidate.id === joinId);
        continue;
      }
      return workflow;
    }
    if (isBranchStepType(current.stepType) && outbound.length > 0) {
      return workflow.branch(
        outbound.map((edge) => {
          const target = graph.nodes.find((n) => n.id === edge.to);
          const condition = async ({
            inputData,
          }: {
            inputData: Record<string, unknown>;
          }) => inputData.continuation === edge.condition;
          if (!armNeedsNesting(graph, target)) {
            return [condition, stepById.get(edge.to)];
          }
          const arm = modules.createWorkflow({
            id: armWorkflowId(runId, edge.to),
            inputSchema: z.any(),
            outputSchema: z.any(),
          });
          return [
            condition,
            chainWorkflow(
              arm,
              target,
              graph,
              stepById,
              modules,
              runId,
              new Set(visited)
            ).commit(),
          ];
        })
      );
    }
    if (loop) {
      for (let index = 0; index < loop.cap; index += 1) {
        for (const step of loop.body) {
          const stepId = index === 0 ? step.id : `${step.id}#${index}`;
          visited.add(step.id);
          workflow = workflow.then(stepById.get(stepId));
        }
        if (current.stepType === 'until') {
          workflow = workflow.then(stepById.get(`${current.id}#${index + 1}`));
        }
      }
      node = loop.after;
      continue;
    }
    const next = outbound[0];
    node = next ? graph.nodes.find((n) => n.id === next.to) : undefined;
  }
  return workflow;
}

export interface EngineRunContext {
  runId: string;
  project: string;
  initiatorUserId: string;
}

/**
 * Translates a stored graph into a Mastra workflow whose step bodies are Apex's.
 *
 * Mastra's workflows are authored as code and Apex's are rows, so this is the join between the two
 * and the reason the integration is possible at all. It is built per call rather than registered
 * once because the graph differs per pinned version, and a run must follow the version it started
 * on for its whole life.
 *
 * Schemas are deliberately permissive. Step payloads are Apex's `config` blobs, already validated
 * against the step registry at publish time; re-describing them in zod here would put the same
 * contract in two places and make adding a step type a change to both.
 */
export function translate(
  graph: PlaybookGraph,
  context: EngineRunContext,
  modules: EngineModules
) {
  const { createWorkflow, createStep } = modules;

  const createApexStep = (node: PlaybookGraphNode, engineStepId: string) =>
    createStep({
      id: engineStepId,
      inputSchema: z.any(),
      resumeSchema: z.any(),
      suspendSchema: z.any(),
      outputSchema: z.any(),
      execute: async ({ resumeData, suspend }: any) => {
        /*
         * Being resumed. The step's Apex row was already moved to `completed` by whatever resolved
         * it — `submitApprovalDecision` for a gate, the terminal-event listener for an agent run —
         * and those are the single place a suspended step completes. Writing it again here would
         * put that transition in two places and make one of them wrong eventually.
         */
        if (resumeData) return { stepId: engineStepId };
        if (
          await loopStepShouldSkip(context.runId, graph, node, engineStepId)
        ) {
          if (iterationIndex(engineStepId).index === 0) {
            const skipped = await beginStepRun({
              runId: context.runId,
              stepId: engineStepId,
              stepType: node.stepType,
              inputInline: { skipped: true },
            });
            await completeStepRunIfOpen({
              stepRunId: skipped.id,
              output: { skipped: true },
            });
          }
          return { stepId: engineStepId, skipped: true };
        }
        await exposeForeachItem(context.runId, graph, engineStepId);
        const stepConfig = engineUntilConfig(graph, node, engineStepId);
        // Checkpoint before creating a running row or contacting GitHub. resume() requires an
        // actual suspended engine snapshot; a process killed during an ordinary step has none.
        if (isIssueSet(node.stepType, stepConfig)) return suspend({ stepId: engineStepId });
        const boundConfig = await resolveRunStepConfig(
          context.runId,
          stepConfig
        );
        const stepRun = await beginStepRun({
          runId: context.runId,
          stepId: engineStepId,
          stepType: node.stepType,
          inputInline: boundConfig,
        });

        try {
          // Resolve through the current registry at the last boundary before adapter dispatch.
          // A pinned version may predate a step type's reclassification to `leaves-apex`.
          assertStepGateSatisfied(graph, node.id);
        } catch (error) {
          if (
            error instanceof PlaybookGuardViolationError &&
            error.violation.kind === 'ungated-leaves-apex'
          ) {
            await failStepRunForHuman({
              stepRunId: stepRun.id,
              reason: error.message,
            });
            return suspend({ stepId: engineStepId });
          }

          await failStepRun({
            stepRunId: stepRun.id,
            reason:
              error instanceof Error
                ? error.message
                : `Step ${engineStepId} failed`,
          });
          throw error;
        }

        let outcome;
        try {
          /*
           * Adapter dispatch resolves the published templates itself. Passing the already-
           * substituted `boundConfig` would run that pass again on leftover `${input.*}` /
           * `${steps.*.*}` inside agent text and overwrite the stored input.
           */
          outcome = await executeStep({
            runId: context.runId,
            stepRunId: stepRun.id,
            stepId: engineStepId,
            stepType: node.stepType,
            project: context.project,
            initiatorUserId: context.initiatorUserId,
            config: stepConfig,
            graph,
          });
        } catch (error) {
          if (error instanceof PlaybookRunTerminatedError) throw error;
          await failStepRun({
            stepRunId: stepRun.id,
            reason:
              error instanceof Error
                ? error.message
                : `Step ${engineStepId} failed`,
          });
          // Rethrown so Mastra stops the chain too. Apex's run row is failed by the caller.
          throw error;
        }

        /*
         * The adapter has already written its own suspension row, including the deadline and the
         * agent run id. Mastra is told to park so that its notion of position matches Apex's.
         */
        if (outcome.kind === 'suspended') {
          const s = await suspend({ stepId: engineStepId });
          return s;
        }

        // Conditional because adapters own their status writes; this is the backstop for one that
        // reports completion without having recorded it.
        await completeStepRunIfOpen({
          stepRunId: stepRun.id,
          output: outcome.output,
        });
        if (outcome.output?.outcome === 'stale') {
          throw new PlaybookRunTerminatedError();
        }
        return { stepId: engineStepId, ...(outcome.output ?? {}) };
      },
    });

  const stepById = new Map(
    graph.nodes.map((node) => [node.id, createApexStep(node, node.id)])
  );
  for (const node of graph.nodes) {
    const loop = unrolledLoop(graph, node);
    if (!loop) continue;
    for (let index = 1; index < loop.cap; index += 1) {
      for (const step of loop.body) {
        stepById.set(
          `${step.id}#${index}`,
          createApexStep(step, `${step.id}#${index}`)
        );
      }
      if (node.stepType === 'until') {
        stepById.set(
          `${node.id}#${index}`,
          createApexStep(node, `${node.id}#${index}`)
        );
      }
    }
    if (node.stepType === 'until') {
      stepById.set(
        `${node.id}#${loop.cap}`,
        createApexStep(node, `${node.id}#${loop.cap}`)
      );
    }
  }

  const workflow = createWorkflow({
    id: `apex-playbook-${context.runId}`,
    inputSchema: z.any(),
    outputSchema: z.any(),
  });
  return chainWorkflow(
    workflow,
    startNode(graph),
    graph,
    stepById,
    modules,
    context.runId,
    new Set()
  ).commit();
}

/** Where driving a run stopped. Apex vocabulary; the engine's own statuses do not leave this file. */
export type EngineEnd = 'suspended' | 'completed' | 'failed' | 'deferred';

export interface EngineOutcome {
  endedAs: EngineEnd;
  /** Set when `endedAs` is `suspended`. */
  suspendedStepId?: string;
  /** Set when `endedAs` is `failed`, so a caller can rethrow what actually went wrong. */
  error?: unknown;
}

/**
 * Builds the container and hands back the one workflow this run needs.
 *
 * **The wrapper object is load-bearing — do not return the workflow directly.** A Mastra workflow
 * has a `then` method, because `.then(step)` is how steps are chained onto it. That makes it a
 * thenable, so `await`ing one hands `resolve` and `reject` to the builder as though they were
 * steps: the workflow quietly grows two junk steps and the promise never settles. The symptom is
 * an engine call that hangs forever with no error and no step ever executing, which is an
 * expensive thing to diagnose twice.
 */
async function workflowFor(
  graph: PlaybookGraph,
  context: EngineRunContext
): Promise<{ workflow: any }> {
  const modules = await loadModules();
  const store = await loadStore();

  const mastra = new modules.Mastra({
    storage: store,
    workflows: { run: translate(graph, context, modules) },
    logger: false,
  });
  return { workflow: mastra.getWorkflow('run') };
}

/** Reads the parked step out of an engine result, whatever shape it reports it in. */
interface WorkflowResult {
  status?: string;
  suspended?: Array<string | string[]>;
  error?: unknown;
}

interface WorkflowCheckpoint {
  status?: string;
  isFromInMemory?: boolean;
  suspendedPaths?: Record<string, unknown>;
  steps?: Record<string, {
    status?: string;
    suspendPayload?: { __workflow_meta?: { path?: string[] } };
  }>;
}

function settledResume(
  state: WorkflowCheckpoint | null,
  path: string | string[]
): EngineOutcome | undefined {
  if (!state || state.isFromInMemory) return undefined;
  if (state.status === 'success') return { endedAs: 'completed' };
  // The Apex step can finish before the engine has saved its suspension, or another caller
  // can be carrying the workflow forward. Let the sweep revisit it after the checkpoint lands.
  if (state.status === 'running' || state.status === 'pending') {
    return { endedAs: 'deferred' };
  }
  const key = Array.isArray(path) ? path.join('.') : path;
  if (state.status === 'suspended' && state.steps?.[key]?.status === 'success') {
    // The requested step already resumed, even if its successor is in the same nested arm.
    return { endedAs: 'deferred' };
  }
  return undefined;
}

function isResumeClaimConflict(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'id' in error &&
    error.id === 'WORKFLOW_RESUME_ALREADY_CLAIMED';
}

function suspendedStepFrom(result: WorkflowResult): string | undefined {
  const suspended = result?.suspended;
  if (!Array.isArray(suspended) || suspended.length === 0) return undefined;
  const first = suspended[0];
  return Array.isArray(first) ? first[first.length - 1] : first;
}

function endFrom(result: WorkflowResult): EngineOutcome {
  if (result?.status === 'suspended') {
    return { endedAs: 'suspended', suspendedStepId: suspendedStepFrom(result) };
  }
  if (result?.status === 'success') return { endedAs: 'completed' };
  return { endedAs: 'failed', error: result?.error ?? new Error(`Run ended as "${result?.status}"`) };
}

function issueSetNode(graph: PlaybookGraph, id: string) {
  const node = graph.nodes.find(n => n.id === iterationIndex(id).baseId);
  return node && isIssueSet(node.stepType, node.config) ? node : undefined;
}

/** Drive only an issue-set checkpoint. Keep it parked while a publisher is live or needs a human. */
async function drainIssueCheckpoints(
  graph: PlaybookGraph, context: EngineRunContext,
  run: { resume(args: { step: string | string[]; resumeData: { stepId: string } }): Promise<WorkflowResult> },
  result: WorkflowResult,
): Promise<EngineOutcome> {
  while (result?.status === 'suspended') {
    const paths: (string | string[])[] = result.suspended ?? [];
    const path = paths.find(p => issueSetNode(graph, typeof p === 'string' ? p : p[p.length - 1]));
    if (!path) break;
    const id = typeof path === 'string' ? path : path[path.length - 1];
    const node = issueSetNode(graph, id)!;
    const config = node.config ?? {};
    const row = await beginStepRun({ runId: context.runId, stepId: id, stepType: node.stepType,
      inputInline: await resolveRunStepConfig(context.runId, config) });
    const next = await executeIssueSetOnce(row.id, async (completed, stillOwns) => {
      try {
        if (!completed) {
          assertStepGateSatisfied(graph, node.id);
          const outcome = await executeStep({ ...context, stepRunId: row.id, stepId: id, stepType: node.stepType, config, graph });
          if (outcome.kind === 'suspended') return null;
        }
      } catch (error) {
        if (!(await stillOwns())) return null;
        const reason = error instanceof Error ? error.message : String(error);
        if (error instanceof PlaybookGuardViolationError && error.violation.kind === 'ungated-leaves-apex') {
          await failStepRunForHuman({ stepRunId: row.id, reason });
          return null;
        }
        await failStepRun({ stepRunId: row.id, reason });
        throw error;
      }
      if (!(await stillOwns())) return null;
      return run.resume({ step: path, resumeData: { stepId: id } });
    });
    if (!next) return { endedAs: 'suspended', suspendedStepId: id };
    result = next;
  }
  return endFrom(result);
}

/**
 * Drives a run from its first step until one parks, one fails, or the graph runs out.
 *
 * The engine's run id is Apex's run id. Apex owns run identity, and sharing the id is what lets any
 * process resume a run knowing nothing but the row — proven across processes and across instances
 * before this was written.
 */
export async function startRunOnEngine(
  graph: PlaybookGraph,
  context: EngineRunContext
): Promise<EngineOutcome> {
  const { workflow } = await workflowFor(graph, context);
  const run = await workflow.createRun({ runId: context.runId });

  try {
    return await drainIssueCheckpoints(graph, context, run, await run.start({ inputData: {} }));
  } catch (error) {
    if (isResumeClaimConflict(error)) return { endedAs: 'deferred' };
    if (error instanceof Error && error.name === 'PlaybookRunTerminatedError') {
      return { endedAs: 'completed' };
    }
    return { endedAs: 'failed', error };
  }
}

/**
 * Continues a run whose step has been resolved outside the engine.
 *
 * Every suspension Apex creates is woken by something Apex owns — an approval decision, a terminal
 * agent-run event, or the sweep — so the engine is never asked to discover that a step finished. It
 * is handed the step id and told to carry on. That is also why no distributed event bus is needed
 * for multi-instance deployment: delivery is `pg_notify`'s job, not the engine's.
 */
export async function resumeRunOnEngine(
  graph: PlaybookGraph,
  context: EngineRunContext,
  stepId: string
): Promise<EngineOutcome> {
  const { workflow } = await workflowFor(graph, context);
  const path = engineResumeStep(graph, context.runId, stepId);
  const readCheckpoint = (): Promise<WorkflowCheckpoint | null> =>
    workflow.getWorkflowRunById(context.runId, { fields: ['steps', 'suspendedPaths'] });
  const run = await workflow.createRun({ runId: context.runId });

  try {
    const state = await readCheckpoint();
    const settled = settledResume(state, path);
    if (settled?.endedAs === 'completed') return settled;
    if (graph.nodes.some(n => isIssueSet(n.stepType, n.config))) {
      // The process may have stopped after the engine checkpoint but before beginStepRun.
      // In that case the sweep knows only the preceding completed step. Trust the stored cursor.
      const parkedPaths: string[][] = Object.keys(state?.suspendedPaths ?? {}).map(top =>
        [top, ...(state?.steps?.[top]?.suspendPayload?.__workflow_meta?.path ?? [])]);
      const requested = parkedPaths.find(p => p[p.length - 1] === stepId);
      const candidates = requested ? [requested] : issueSetNode(graph, stepId) ? [] : parkedPaths;
      const issuePath = candidates.find(p => issueSetNode(graph, p[p.length - 1]));
      if (state?.status === 'suspended' && issuePath) {
        return await drainIssueCheckpoints(graph, context, run, { status: 'suspended', suspended: [issuePath] });
      }
      if (settled) return settled;
      if (issueSetNode(graph, stepId)) {
        // A concurrent publisher already resumed this checkpoint. Never resume its successor.
        // If the step itself is still running without an owner (e.g. a lost engine snapshot),
        // leave a specific human action instead of returning "suspended" on every sweep.
        await parkIssueSetWithoutCheckpoint(context.runId, stepId);
        return { endedAs: 'suspended', suspendedStepId: stepId };
      }
    }
    if (settled) return settled;
    return await drainIssueCheckpoints(graph, context, run, await run.resume({
      step: path,
      resumeData: { stepId },
    }));
  } catch (error) {
    // The engine claims the suspension atomically. A caller that loses the claim didn't run
    // any steps and must not overwrite the winning caller's run status.
    if (isResumeClaimConflict(error)) return { endedAs: 'deferred' };
    if (error instanceof Error && (
      error.message === 'This workflow run was not suspended' ||
      error.message.startsWith(`This workflow step "${Array.isArray(path) ? path[0] : path}" was not suspended.`)
    )) {
      // Another caller may have advanced between our checkpoint read and the engine's read.
      // Confirm progress before treating a rejected resume as harmless.
      const current = settledResume(await readCheckpoint().catch(() => null), path);
      if (current) return current;
    }
    if (error instanceof Error && error.name === 'PlaybookRunTerminatedError') {
      return { endedAs: 'completed' };
    }
    return { endedAs: 'failed', error };
  }
}

/**
 * Re-executes one existing retryable Apex step row, then resumes traversal from that node.
 *
 * This narrow operation exists because Mastra's public restart operation restarts a workflow, not
 * one Apex-owned failed row. The same runtime gate and adapter dispatch used by normal traversal
 * run again here; no engine type escapes this wrapper.
 */
export async function retryStepRunOnEngine(
  graph: PlaybookGraph,
  context: EngineRunContext,
  stepRunId: string,
  stepId: string
): Promise<EngineOutcome> {
  const node = graph.nodes.find(
    (candidate) => candidate.id === iterationIndex(stepId).baseId
  );
  if (!node) {
    return {
      endedAs: 'failed',
      error: new Error(`No graph node "${stepId}" to retry.`),
    };
  }
  if (isIssueSet(node.stepType, node.config)) return resumeRunOnEngine(graph, context, stepId);

  try {
    // BR-013: this is deliberately re-evaluated on every attempt.
    assertStepGateSatisfied(graph, node.id);

    const outcome = await executeStep({
      runId: context.runId,
      stepRunId,
      stepId,
      stepType: node.stepType,
      project: context.project,
      initiatorUserId: context.initiatorUserId,
      config: engineUntilConfig(graph, node, stepId),
      graph,
    });

    if (outcome.kind === 'suspended') {
      return { endedAs: 'suspended', suspendedStepId: stepId };
    }

    await completeStepRunIfOpen({ stepRunId, output: outcome.output });
    if (outcome.output?.outcome === 'stale') {
      throw new PlaybookRunTerminatedError();
    }
    return resumeRunOnEngine(graph, context, stepId);
  } catch (error) {
    if (error instanceof Error && error.name === 'PlaybookRunTerminatedError') {
      return { endedAs: 'completed' };
    }
    return { endedAs: 'failed', error };
  }
}

/** Terminates a run in the engine. Apex's own row is the caller's business. */
export async function cancelRunOnEngine(
  graph: PlaybookGraph,
  context: EngineRunContext
): Promise<void> {
  const { workflow } = await workflowFor(graph, context);
  const run = await workflow.createRun({ runId: context.runId });
  await run.cancel();
}
