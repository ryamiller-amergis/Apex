/**
 * The six structural guards, in one place because they are called from two.
 *
 * Graph shape is checked when a version is published; concurrency is checked when a run starts or
 * a step suspends. Splitting them across those callers would guarantee the two drift — the usual
 * way being that a new caller of one forgets the other exists.
 *
 * Publication also asks the step-type registry what each node is: whether the type exists, whether
 * its config is one the type would accept, and — TBI-034 — whether anything that reaches outside
 * Apex has an approval gate on every edge into it. The registry is a map built at module load, so
 * reading it costs nothing and changes none of what follows.
 *
 * Every check here is synchronous, deterministic and network-free, which BR-007 requires and
 * VT-18 asserts by stubbing the network to throw and running the guards through it. No guard reads
 * cost data. Cost in this system is advisory, arrives late and is allowed to undercount; a run
 * refused on a number with those properties would be refused unreproducibly.
 */
import { and, count, eq, inArray, ne } from 'drizzle-orm';
import { z, type ZodError } from 'zod';
import { db } from '../db/drizzle';
import { playbookRuns, playbookStepRuns } from '../db/schema';
import { collectStepBindingReferences } from './playbookBindingResolver';
import { PlaybookStepSchemaError } from './playbookSteps/descriptorValidation';
import {
  PlaybookStepTypeError,
  getStepTypeDescriptor,
  isAgentStepType,
  isApprovalGateStepType,
  isBranchStepType,
  isRegisteredStepType,
} from './playbookSteps/registry';
import {
  PlaybookBranchConditionError,
  validateBranchCondition,
} from './playbookSteps/branchConditionEvaluator';
import {
  PlaybookMcpCapabilityError,
  assertCursorAgentsUseReadOnlyMcp,
  isReadOnlyCursorAgentNode,
} from './playbookMcpCapabilityService';
import { connectorConfigWrites } from '../../shared/types/playbookConnectors';
import {
  PLAYBOOK_GUARD_LIMITS,
  playbookStepNeedsTitle,
  type PlaybookDryRunIssue,
  type PlaybookGraph,
  type PlaybookGraphNode,
  type PlaybookGuardViolation,
  type PlaybookGuardViolationKind,
  type PlaybookStepTypeDescriptor,
} from '../../shared/types/playbook';

/**
 * Thrown by every guard, carrying which one refused.
 *
 * Callers map `violation.kind` to a status code; people read `message`. Both matter — a 400 with
 * no number in it tells an author their Playbook is wrong but not how to fix it, which is why
 * every message below names the cap and the observed value.
 */
export class PlaybookGuardViolationError extends Error {
  readonly violation: PlaybookGuardViolation;
  /** The step this violation is on, when it is on one. Not part of `violation`, which callers match exactly. */
  readonly nodeId?: string;
  /** The connection this violation is on, when it is on one. */
  readonly edge?: { from: string; to: string };

  constructor(
    kind: PlaybookGuardViolationKind,
    message: string,
    scope: { nodeId?: string; edge?: { from: string; to: string } } = {}
  ) {
    super(message);
    this.name = 'PlaybookGuardViolationError';
    this.violation = { kind, message };
    if (scope.nodeId !== undefined) this.nodeId = scope.nodeId;
    if (scope.edge !== undefined) this.edge = scope.edge;
  }
}

/** The step id an error is about, when it carries one. */
export function nodeIdOfError(error: unknown): string | undefined {
  const nodeId = (error as { nodeId?: unknown } | null | undefined)?.nodeId;
  return typeof nodeId === 'string' && nodeId ? nodeId : undefined;
}

/** How many nodes in this graph are agent turns. The registry decides which types those are. */
export function countAgentSteps(graph: PlaybookGraph): number {
  return graph.nodes.filter((node) => isAgentStepType(node.stepType)).length;
}

function loopCap(node: PlaybookGraph['nodes'][number]): number {
  const raw = node.config?.maxIterations;
  const cap = typeof raw === 'number' && Number.isInteger(raw) && raw > 0 ? raw : 1;
  return cap;
}

/**
 * Agent turns a published graph can reach, counting every parallel arm and every
 * iteration a foreach or until step is allowed to run.
 */
export function worstCaseAgentSteps(graph: PlaybookGraph): number {
  const multiplied = new Set<string>();
  let total = 0;
  for (const loop of graph.nodes) {
    if (loop.stepType !== 'foreach' && loop.stepType !== 'until') continue;
    const cap = loopCap(loop);
    const pending = graph.edges.filter((edge) => edge.from === loop.id).map((edge) => edge.to);
    const seen = new Set<string>([loop.id]);
    while (pending.length > 0) {
      const current = pending.shift()!;
      if (seen.has(current)) continue;
      seen.add(current);
      const node = graph.nodes.find((candidate) => candidate.id === current);
      if (!node || node.stepType === 'join') continue;
      if (isAgentStepType(node.stepType)) {
        total += cap;
        multiplied.add(node.id);
      }
      pending.push(...graph.edges.filter((edge) => edge.from === node.id).map((edge) => edge.to));
    }
  }
  for (const node of graph.nodes) {
    if (isAgentStepType(node.stepType) && !multiplied.has(node.id)) total += 1;
  }
  return total;
}

/** The widest set of outbound edges from any single node. One means a linear graph. */
export function maxFanOut(graph: PlaybookGraph): number {
  const outbound = new Map<string, number>();
  for (const edge of graph.edges) {
    outbound.set(edge.from, (outbound.get(edge.from) ?? 0) + 1);
  }
  return outbound.size === 0 ? 0 : Math.max(...outbound.values());
}

/**
 * Returns the nodes forming a cycle, or `undefined` when the graph is acyclic.
 *
 * Depth-first with a `visiting` set, which is the standard colouring: a node reached while still
 * on the current path closes a loop. Returning the participating nodes rather than a boolean is
 * what lets the refusal name the cycle — "your Playbook has a loop" sends an author hunting
 * through twenty steps, and with a 20-step ceiling the cost of tracking the path is nothing.
 */
export function findCycle(graph: PlaybookGraph): string[] | undefined {
  const outbound = new Map<string, string[]>();
  for (const edge of graph.edges) {
    const existing = outbound.get(edge.from);
    if (existing) existing.push(edge.to);
    else outbound.set(edge.from, [edge.to]);
  }

  const visited = new Set<string>();
  const visiting = new Set<string>();
  const path: string[] = [];

  function walk(nodeId: string): string[] | undefined {
    if (visiting.has(nodeId)) {
      // Trim the prefix that led into the loop but is not part of it.
      return path.slice(path.indexOf(nodeId));
    }
    if (visited.has(nodeId)) return undefined;

    visiting.add(nodeId);
    path.push(nodeId);

    for (const next of outbound.get(nodeId) ?? []) {
      const cycle = walk(next);
      if (cycle) return cycle;
    }

    visiting.delete(nodeId);
    visited.add(nodeId);
    path.pop();
    return undefined;
  }

  for (const node of graph.nodes) {
    const cycle = walk(node.id);
    if (cycle) return cycle;
  }
  return undefined;
}

/**
 * How a graph node's step type is resolved to the contract it declares.
 *
 * Injectable so the rule can be run against descriptors the registry has never heard of — the
 * conformance test registers a fourth `leaves-apex` type and expects the same refusal — and so the
 * runtime can later pass whichever registry is in force at execution time rather than the one a
 * version was published under.
 */
export type PlaybookStepDescriptorLookup = (
  stepType: string
) => PlaybookStepTypeDescriptor | undefined;

/** Undefined, not a throw, for a type nobody registered: the caller decides what that means. */
const registryLookup: PlaybookStepDescriptorLookup = (stepType) =>
  isRegisteredStepType(stepType) ? getStepTypeDescriptor(stepType) : undefined;

/** A graph node naming a step type the registry cannot resolve. */
export class PlaybookGraphStepTypeError extends PlaybookStepTypeError {
  readonly nodeId: string;

  constructor(nodeId: string, stepType: string) {
    super(
      `Playbook step "${nodeId}" names the step type "${stepType}", which no registered step ` +
        'type matches. A step nothing can execute must not reach a published version.'
    );
    this.name = 'PlaybookGraphStepTypeError';
    this.nodeId = nodeId;
  }
}

/** A rule that holds one step to account, such as an approval gate that names no step to protect. */
export class PlaybookGraphNodeRuleError extends PlaybookStepTypeError {
  readonly nodeId: string;

  constructor(nodeId: string, message: string) {
    super(message);
    this.name = 'PlaybookGraphNodeRuleError';
    this.nodeId = nodeId;
  }
}

/**
 * A graph node whose `config` its own step type would reject.
 *
 * Named for the node rather than only the type, because a graph may hold several steps of one type
 * and "notify is missing a title" does not say which one.
 */
export class PlaybookGraphNodeConfigError extends PlaybookStepSchemaError {
  readonly nodeId: string;

  constructor(nodeId: string, stepType: string, error: ZodError) {
    super(stepType, 'input', error);
    this.name = 'PlaybookGraphNodeConfigError';
    this.nodeId = nodeId;
    this.message = `Playbook step "${nodeId}": ${this.message}`;
  }
}

export class PlaybookGraphBindingError extends PlaybookStepTypeError {
  readonly nodeId: string;

  constructor(nodeId: string, placeholder: string, reason: string) {
    super(`Playbook step "${nodeId}" cannot use binding "${placeholder}": ${reason}.`);
    this.name = 'PlaybookGraphBindingError';
    this.nodeId = nodeId;
  }
}

export class PlaybookGraphStepVersionError extends PlaybookStepTypeError {
  readonly nodeId: string;

  constructor(nodeId: string, stepType: string, version: number, currentVersion: number) {
    super(
      `Playbook step "${nodeId}" uses ${stepType} contract version ${version}, but this Apex ` +
        `version supports contract versions 1 through ${currentVersion}.`
    );
    this.name = 'PlaybookGraphStepVersionError';
    this.nodeId = nodeId;
  }
}

/**
 * Whether this step type is a human approval checkpoint.
 *
 * Asked of the descriptor rather than matched against the name `approval-gate`, because the
 * registry is the only place a step type is declared and a rule that branches on a type's name
 * would be a second declaration of the same vocabulary. What makes a gate a gate is that it parks
 * the run until a person decides, which is exactly what these two fields say.
 */
function isApprovalGate(descriptor: PlaybookStepTypeDescriptor | undefined): boolean {
  return descriptor?.canSuspend === true && descriptor.suspendReason === 'approval_gate';
}

function canReach(graph: PlaybookGraph, from: string, to: string): boolean {
  const pending = [from];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const current = pending.shift()!;
    if (current === to) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    pending.push(...graph.edges.filter((edge) => edge.from === current).map((edge) => edge.to));
  }
  return false;
}

function outputHasField(descriptor: PlaybookStepTypeDescriptor, field: string): boolean {
  let schema: z.ZodTypeAny = descriptor.outputSchema;
  while (
    schema instanceof z.ZodOptional ||
    schema instanceof z.ZodNullable ||
    schema instanceof z.ZodDefault
  ) {
    schema = (schema._def as unknown as { innerType: z.ZodTypeAny }).innerType;
  }
  return schema instanceof z.ZodObject && field in schema.shape;
}

/**
 * Every cross-step binding names an ancestor and a declared output field.
 *
 * `targets` narrows the check to some steps, so the issue collector can report each step's
 * problem on its own. Publish passes none and checks them all.
 */
export function assertBindingsResolvable(
  graph: PlaybookGraph,
  lookup: PlaybookStepDescriptorLookup = registryLookup,
  targets: readonly PlaybookGraphNode[] = graph.nodes
): void {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));

  for (const target of targets) {
    for (const binding of collectStepBindingReferences(target.config ?? {})) {
      const source = nodes.get(binding.stepId);
      if (!source) {
        throw new PlaybookGraphBindingError(
          target.id,
          binding.placeholder,
          `source step "${binding.stepId}" is absent`
        );
      }
      const untilReadsItsBody = target.stepType === 'until'
        && graph.edges.filter((edge) => edge.from === target.id).length === 1
        && graph.edges.some((edge) => edge.from === target.id && edge.to === source.id);
      if (!untilReadsItsBody && (source.id === target.id || !canReach(graph, source.id, target.id))) {
        throw new PlaybookGraphBindingError(
          target.id,
          binding.placeholder,
          `source step "${binding.stepId}" is not a prior step`
        );
      }
      if (binding.armStepId) {
        if (source.stepType !== 'join' || source.config?.policy !== 'all') {
          throw new PlaybookGraphBindingError(
            target.id,
            binding.placeholder,
            `arm "${binding.armStepId}" is only readable from a join that waits for every arm`
          );
        }
        const predecessors = source.config?.predecessors;
        const waited = Array.isArray(predecessors) && predecessors.includes(binding.armStepId);
        const arm = nodes.get(binding.armStepId);
        if (!waited || !arm || !canReach(graph, arm.id, source.id)) {
          throw new PlaybookGraphBindingError(
            target.id,
            binding.placeholder,
            `arm "${binding.armStepId}" is not an arm this join waits for`
          );
        }
        const armDescriptor = lookup(arm.stepType);
        if (!armDescriptor || !outputHasField(armDescriptor, binding.field)) {
          throw new PlaybookGraphBindingError(
            target.id,
            binding.placeholder,
            `field "${binding.field}" is not declared by arm "${binding.armStepId}"`
          );
        }
        continue;
      }
      const descriptor = lookup(source.stepType);
      if (!descriptor || !outputHasField(descriptor, binding.field)) {
        throw new PlaybookGraphBindingError(
          target.id,
          binding.placeholder,
          `field "${binding.field}" is not declared by step "${binding.stepId}"`
        );
      }
    }
  }
}

/**
 * Every node reachable from a start node (nothing points into it) without the path crossing an
 * approval gate.
 *
 * A leaves-apex node outside this set has an approval gate somewhere on every path that reaches
 * it — not necessarily as the step immediately before it. `gate → create-item → cloud-agent`
 * protects the cloud-agent step the same way `gate → cloud-agent` would, because nothing between
 * the gate and the cloud agent can act on its own; the create step runs deterministically from
 * what the gate already approved. Reaching a gate consumes it for this traversal: once a path
 * crosses one, that path stops contributing to the exposed set, so anything downstream of a gate
 * is exposed again only if some other path reaches it without crossing a gate at all — which is
 * exactly the one-gated-one-bypass case this rule still has to refuse.
 *
 * An empty inbound set makes a node a start by definition, so a first step is always exposed —
 * nothing can precede it for a gate to have been on.
 */
function nodesExposedWithoutGate(
  graph: PlaybookGraph,
  stepTypeById: Map<string, string>,
  lookup: PlaybookStepDescriptorLookup
): Set<string> {
  const outbound = new Map<string, string[]>();
  for (const edge of graph.edges) {
    const existing = outbound.get(edge.from);
    if (existing) existing.push(edge.to);
    else outbound.set(edge.from, [edge.to]);
  }
  const inboundCount = new Map<string, number>();
  for (const node of graph.nodes) inboundCount.set(node.id, 0);
  for (const edge of graph.edges) {
    inboundCount.set(edge.to, (inboundCount.get(edge.to) ?? 0) + 1);
  }

  const exposed = new Set<string>();
  const queue = graph.nodes
    .filter((node) => (inboundCount.get(node.id) ?? 0) === 0)
    .map((node) => node.id);

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (exposed.has(current)) continue;
    exposed.add(current);
    if (isApprovalGate(lookup(stepTypeById.get(current) ?? ''))) continue;
    for (const next of outbound.get(current) ?? []) {
      if (!exposed.has(next)) queue.push(next);
    }
  }
  return exposed;
}

/** Whether this node reaches outside Apex and sits in the exposed set computed above. */
function isUngatedLeavesApexNode(
  node: PlaybookGraphNode,
  exposed: Set<string>,
  lookup: PlaybookStepDescriptorLookup
): boolean {
  // A server-verified read-only cursor profile does not leave Apex, despite the conservative
  // descriptor classification used for legacy/unknown agent configurations.
  if (isReadOnlyCursorAgentNode(node)) return false;
  // A connector is a read by step type. A write operation changes something outside Apex.
  if (node.stepType === 'connector' && connectorConfigWrites(node.config)) {
    return exposed.has(node.id);
  }
  if (lookup(node.stepType)?.sideEffect !== 'leaves-apex') return false;
  return exposed.has(node.id);
}

/**
 * Every `leaves-apex` node in this graph not protected by an approval gate somewhere upstream of
 * it, per TBI-034.
 *
 * Pure, synchronous and network-free: it reads the graph it is handed and the descriptors the
 * lookup returns, and nothing else. It neither rewrites the graph nor inserts the missing gate —
 * where a checkpoint belongs is the author's decision, and a validator that quietly supplied one
 * would be approving the thing it exists to refuse.
 */
export function findUngatedLeavesApexSteps(
  graph: PlaybookGraph,
  lookup: PlaybookStepDescriptorLookup = registryLookup
): string[] {
  const stepTypeById = new Map(graph.nodes.map((node) => [node.id, node.stepType]));
  const exposed = nodesExposedWithoutGate(graph, stepTypeById, lookup);

  return graph.nodes
    .filter((node) => isUngatedLeavesApexNode(node, exposed, lookup))
    .map((node) => node.id);
}

function ungatedViolation(nodeIds: string[]): PlaybookGuardViolationError {
  const named = nodeIds.map((nodeId) => `"${nodeId}"`).join(', ');
  return new PlaybookGuardViolationError(
    'ungated-leaves-apex',
    `${nodeIds.length === 1 ? 'Step' : 'Steps'} ${named} act outside Apex, so every path that ` +
      'reaches them must cross an approval gate first. Add a gate upstream of each one, or route ' +
      'every path into it through an existing gate; a step that leaves Apex cannot be the first ' +
      'step, because nothing precedes it.',
    nodeIds.length === 1 ? { nodeId: nodeIds[0] } : {}
  );
}

/**
 * The same rule asked about one node, for a caller holding a graph and the step it is about to run.
 *
 * The runtime needs this because a published graph's classifications are the ones that were in
 * force when it was published, and a step type reclassified to `leaves-apex` since then would
 * otherwise execute ungated. Whole-graph and per-node share `isUngatedLeavesApexNode` so the two
 * answers cannot drift.
 */
export function assertStepGateSatisfied(
  graph: PlaybookGraph,
  stepId: string,
  lookup: PlaybookStepDescriptorLookup = registryLookup
): void {
  const node = graph.nodes.find((candidate) => candidate.id === stepId);
  if (!node) {
    throw new Error(
      `Playbook step "${stepId}" is not a node in this graph, so no gate rule applies to it.`
    );
  }

  const stepTypeById = new Map(graph.nodes.map((candidate) => [candidate.id, candidate.stepType]));
  const exposed = nodesExposedWithoutGate(graph, stepTypeById, lookup);
  if (isUngatedLeavesApexNode(node, exposed, lookup)) {
    throw ungatedViolation([node.id]);
  }
}

/**
 * Every node names a registered step type and carries a config that type accepts.
 *
 * Run before the gate rule because the gate rule reads classifications: a node whose type the
 * registry cannot resolve has no classification, and treating that silence as "harmless" is how an
 * unrecognised step gets published. Config is parsed here rather than at execution because
 * publication is the last moment a graph can be corrected — after it, immutability means a step
 * with a config nothing can execute can only be deprecated.
 */
export function assertGraphStepsResolvable(
  graph: PlaybookGraph,
  lookup: PlaybookStepDescriptorLookup = registryLookup,
  nodes: readonly PlaybookGraphNode[] = graph.nodes
): void {
  for (const node of nodes) {
    const descriptor = lookup(node.stepType);
    if (!descriptor) throw new PlaybookGraphStepTypeError(node.id, node.stepType);
    const stepTypeVersion = node.stepTypeVersion ?? 1;
    if (
      !Number.isInteger(stepTypeVersion) ||
      stepTypeVersion < 1 ||
      stepTypeVersion > descriptor.schemaVersion
    ) {
      throw new PlaybookGraphStepVersionError(
        node.id,
        node.stepType,
        stepTypeVersion,
        descriptor.schemaVersion
      );
    }

    // `safeParse` rather than `parse`, and the result discarded: the graph is the author's and is
    // stored as written, so nothing here may hand back a coerced copy of it.
    const parsed = descriptor.inputSchema.safeParse(node.config ?? {});
    if (!parsed.success) {
      throw new PlaybookGraphNodeConfigError(node.id, node.stepType, parsed.error);
    }
    if (isBranchStepType(node.stepType)) validateBranchCondition(graph, node);
    if (isApprovalGateStepType(node.stepType)) {
      const approverPool = node.config?.approverPool;
      const gatedStepId = node.config?.gatedStepId;
      if ((approverPool || gatedStepId) && !(approverPool && gatedStepId)) {
        throw new PlaybookGraphNodeRuleError(
          node.id,
          `Approval gate "${node.id}" must name both approverPool and gatedStepId.`,
        );
      }
      const reviewsPriorStep = typeof gatedStepId === 'string'
        && canReach(graph, gatedStepId, node.id);
      const gatesNextStep = typeof gatedStepId === 'string'
        && graph.edges.some((edge) => edge.from === node.id && edge.to === gatedStepId);
      if (gatedStepId && !reviewsPriorStep && !gatesNextStep) {
        throw new PlaybookGraphNodeRuleError(
          node.id,
          `Approval gate "${node.id}" must review a prior step or directly precede its gated ` +
            `step "${gatedStepId}".`,
        );
      }
    }
  }
}

/**
 * Every step an author adds, except flow steps, needs a title so a reader can tell steps apart.
 * Checked when an author publishes and on the canvas. Graphs Apex builds itself are not checked.
 */
export function assertStepTitles(
  graph: PlaybookGraph,
  nodes: readonly PlaybookGraphNode[] = graph.nodes
): void {
  for (const node of nodes) {
    if (!playbookStepNeedsTitle(node.stepType)) continue;
    if (typeof node.title === 'string' && node.title.trim()) continue;
    throw new PlaybookGraphNodeRuleError(node.id, `Give step "${node.id}" a title.`);
  }
}

/**
 * Topology checks shared by publish and the authoring canvas.
 *
 * Step budgets and gate/MCP rules stay on the publish path only. The canvas must allow a
 * `cursor-agent` → `notify` draft with no gate while the author is still composing.
 */
function findTopologyViolations(graph: PlaybookGraph): PlaybookGuardViolationError[] {
  const { maxFanOutWidth } = PLAYBOOK_GUARD_LIMITS;
  const violations: PlaybookGuardViolationError[] = [];

  for (const node of graph.nodes) {
    const fanOut = graph.edges.filter((edge) => edge.from === node.id).length;
    const invalid = node.parallel
      ? fanOut < 2 || fanOut > 8
      : fanOut > (isBranchStepType(node.stepType) ? 2 : maxFanOutWidth);
    if (!invalid) continue;
    const step = `${node.stepType} step "${node.id}"`;
    const message = node.parallel
      ? `A parallel split needs 2 to 8 arms. The ${step} leads to ${fanOut}.`
      : isBranchStepType(node.stepType)
        ? `A branch can lead to at most two next steps. The ${step} already leads to ${fanOut}.`
        : `The ${step} can lead to at most ${maxFanOutWidth} next step. Only a branch step can connect to more than one.`;
    violations.push(new PlaybookGuardViolationError('max-fan-out', message, { nodeId: node.id }));
  }

  const inboundCounts = new Map<string, number>();
  for (const edge of graph.edges) {
    inboundCounts.set(edge.to, (inboundCounts.get(edge.to) ?? 0) + 1);
  }
  for (const [id, inbound] of inboundCounts) {
    if (inbound <= 1) continue;
    if (graph.nodes.find((candidate) => candidate.id === id)?.stepType === 'join') continue;
    violations.push(
      new PlaybookGuardViolationError(
        'join',
        `Step "${id}" has ${inbound} inbound paths. Only a join step can receive more than one.`,
        { nodeId: id }
      )
    );
  }

  const cycle = findCycle(graph);
  if (cycle) {
    violations.push(
      new PlaybookGuardViolationError(
        'loop',
        `This Playbook contains a loop: ${cycle.join(' → ')} → ${cycle[0]}. ` +
          'Loops are not permitted; a Playbook must reach an end.',
        { nodeId: cycle[0] }
      )
    );
  }
  return violations;
}

function assertGraphTopologyGuards(graph: PlaybookGraph): void {
  const [first] = findTopologyViolations(graph);
  if (first) throw first;
}

/** A connection whose start or end is not a step in the graph, or undefined when both are. */
function danglingEdgeViolation(
  edge: PlaybookGraph['edges'][number],
  nodeIds: ReadonlySet<string>
): PlaybookGuardViolationError | undefined {
  if (nodeIds.has(edge.from) && nodeIds.has(edge.to)) return undefined;
  const anchor = nodeIds.has(edge.from) ? edge.from : nodeIds.has(edge.to) ? edge.to : undefined;
  return new PlaybookGuardViolationError(
    'join',
    `Connection from "${edge.from}" to "${edge.to}" references a step that is not on the canvas.`,
    { edge: { from: edge.from, to: edge.to }, ...(anchor ? { nodeId: anchor } : {}) }
  );
}

function assertEdgesReferenceSteps(graph: PlaybookGraph): void {
  const nodeIds = new Set(graph.nodes.map((node) => node.id));
  for (const edge of graph.edges) {
    const violation = danglingEdgeViolation(edge, nodeIds);
    if (violation) throw violation;
  }
}

/**
 * Authoring-time check when a connection is dropped or the canvas validates the current draft.
 *
 * Publish still runs the full guard set, including ungated `leaves-apex` and read-only MCP.
 */
export function assertCanvasConnection(graph: PlaybookGraph): void {
  for (const node of graph.nodes) {
    if (!isRegisteredStepType(node.stepType)) {
      throw new PlaybookGraphStepTypeError(node.id, node.stepType);
    }
  }
  assertEdgesReferenceSteps(graph);
  assertGraphTopologyGuards(graph);
  assertBindingsResolvable(graph);
}

/**
 * The publish-time guards, in the order an author most likely tripped.
 *
 * Checked at publish rather than per run because a published version's graph cannot change —
 * BR-006 makes it immutable — so re-deriving the same answer on every start would be waste that
 * also puts a graph walk on the run-start latency path.
 */
export function assertGraphWithinGuards(graph: PlaybookGraph): void {
  const { maxStepsPerRun, maxAgentStepsPerRun } = PLAYBOOK_GUARD_LIMITS;

  if (graph.nodes.length > maxStepsPerRun) {
    throw new PlaybookGuardViolationError(
      'max-steps',
      `This Playbook has ${graph.nodes.length} steps, above the limit of ${maxStepsPerRun} per run.`
    );
  }

  const agentSteps = worstCaseAgentSteps(graph);
  if (agentSteps > maxAgentStepsPerRun) {
    throw new PlaybookGuardViolationError(
      'max-agent-steps',
      `This Playbook has ${agentSteps} agent steps, above the limit of ${maxAgentStepsPerRun} per run.`
    );
  }

  assertEdgesReferenceSteps(graph);
  assertGraphTopologyGuards(graph);

  assertGraphStepsResolvable(graph);
  assertBindingsResolvable(graph);

  const ungated = findUngatedLeavesApexSteps(graph);
  if (ungated.length > 0) throw ungatedViolation(ungated);
}

function issueFromError(error: unknown, fallbackNodeId: string): PlaybookDryRunIssue {
  const edge = (error as { edge?: { from: string; to: string } } | null)?.edge;
  return {
    nodeId: nodeIdOfError(error) ?? fallbackNodeId,
    kind:
      error instanceof PlaybookBranchConditionError
        ? 'branch'
        : error instanceof PlaybookMcpCapabilityError
          ? 'capability'
          : 'graph',
    message: error instanceof Error ? error.message : 'Graph validation failed.',
    ...(edge ? { edge } : {}),
  };
}

/**
 * Every problem in the graph, each tied to the step or connection it is on.
 *
 * The assertions above stop at the first problem, which is right for publish: one reason is enough
 * to refuse. An author fixing a draft needs the whole list, so this runs the same checks one step
 * and one connection at a time and keeps what each throws. It covers every step type, connectors
 * included, because it asks the registry rather than naming types.
 */
export function collectGraphIssues(
  graph: PlaybookGraph,
  lookup: PlaybookStepDescriptorLookup = registryLookup
): PlaybookDryRunIssue[] {
  const issues: PlaybookDryRunIssue[] = [];
  const attempt = (check: () => void, fallbackNodeId = ''): void => {
    try {
      check();
    } catch (error) {
      issues.push(issueFromError(error, fallbackNodeId));
    }
  };

  const { maxStepsPerRun, maxAgentStepsPerRun } = PLAYBOOK_GUARD_LIMITS;
  attempt(() => {
    if (graph.nodes.length > maxStepsPerRun) {
      throw new PlaybookGuardViolationError(
        'max-steps',
        `This Playbook has ${graph.nodes.length} steps, above the limit of ${maxStepsPerRun} per run.`
      );
    }
  });
  attempt(() => {
    const agentSteps = worstCaseAgentSteps(graph);
    if (agentSteps > maxAgentStepsPerRun) {
      throw new PlaybookGuardViolationError(
        'max-agent-steps',
        `This Playbook has ${agentSteps} agent steps, above the limit of ${maxAgentStepsPerRun} per run.`
      );
    }
  });

  const nodeIds = new Set(graph.nodes.map((node) => node.id));
  for (const edge of graph.edges) {
    attempt(() => {
      const violation = danglingEdgeViolation(edge, nodeIds);
      if (violation) throw violation;
    });
  }

  for (const violation of findTopologyViolations(graph)) issues.push(issueFromError(violation, ''));

  for (const node of graph.nodes) {
    attempt(() => assertGraphStepsResolvable(graph, lookup, [node]), node.id);
    attempt(() => assertBindingsResolvable(graph, lookup, [node]), node.id);
    attempt(() => assertCursorAgentsUseReadOnlyMcp({ nodes: [node], edges: [] }), node.id);
    attempt(() => assertStepTitles(graph, [node]), node.id);
  }

  for (const nodeId of findUngatedLeavesApexSteps(graph, lookup)) {
    attempt(() => {
      throw ungatedViolation([nodeId]);
    }, nodeId);
  }

  return issues;
}

/**
 * Runs in this project that are occupying a concurrency slot.
 *
 * `running` only — `suspended` is counted separately and deliberately. See the note on
 * `maxSuspendedRunsPerProject`.
 */
async function countActiveRuns(project: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(playbookRuns)
    .where(and(eq(playbookRuns.project, project), eq(playbookRuns.status, 'running')));

  return row?.value ?? 0;
}

async function countSuspendedRuns(project: string, excludeRunId: string | undefined, executor: Pick<typeof db, 'select'>): Promise<number> {
  const [row] = await executor
    .select({ value: count() })
    .from(playbookRuns)
    .where(
      and(
        eq(playbookRuns.project, project),
        eq(playbookRuns.status, 'suspended'),
        // A run parking its second step must not be refused by its own first suspension.
        ...(excludeRunId ? [ne(playbookRuns.id, excludeRunId)] : [])
      )
    );

  return row?.value ?? 0;
}

/**
 * Admission guard for starting a run. Called before the run row is written, so a refused start
 * leaves no trace to explain to whoever reads the status view.
 */
export async function assertActiveRunCapacity(project: string): Promise<void> {
  const active = await countActiveRuns(project);
  const cap = PLAYBOOK_GUARD_LIMITS.maxActiveRunsPerProject;

  if (active >= cap) {
    throw new PlaybookGuardViolationError(
      'active-run-cap',
      `Project "${project}" already has ${active} running Playbooks, at its cap of ${cap}. ` +
        'Wait for one to finish before starting another.'
    );
  }
}

/**
 * Admission guard for parking a step.
 *
 * Separate from the active-run cap on purpose. Counting suspensions against concurrency would let
 * a handful of runs waiting on absent approvers lock a project out of starting anything — a
 * self-inflicted outage from ordinary neglect. Not counting them at all would leave suspensions
 * unbounded, which is the other half of the same trap.
 */
export async function assertSuspendedRunCapacity(
  project: string,
  excludeRunId?: string,
  executor: Pick<typeof db, 'select'> = db,
): Promise<void> {
  const suspended = await countSuspendedRuns(project, excludeRunId, executor);
  const ceiling = PLAYBOOK_GUARD_LIMITS.maxSuspendedRunsPerProject;

  if (suspended >= ceiling) {
    throw new PlaybookGuardViolationError(
      'suspended-run-ceiling',
      `Project "${project}" already has ${suspended} suspended Playbooks, at its ceiling of ` +
        `${ceiling}. Resolve or cancel one before parking another.`
    );
  }
}

/** Steps still open across a run, used by the sweep to tell a finished run from a stalled one. */
export async function countOpenStepRuns(runId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(playbookStepRuns)
    .where(
      and(
        eq(playbookStepRuns.runId, runId),
        inArray(playbookStepRuns.status, ['pending', 'running', 'suspended'])
      )
    );

  return row?.value ?? 0;
}
