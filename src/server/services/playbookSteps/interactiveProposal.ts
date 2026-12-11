/**
 * Rules for the proposal of an Agent task whose Skill is interactive (FEAT-003, BR-006).
 *
 * A proposal is the agent's latest answer on the step's thread, and only when that answer ends with
 * the `READY FOR APPROVAL` line (see proposalMarker.ts). The assignee may approve it only
 * when it passes the loose result check and the skill's output kind check. Both are pure functions
 * here so the approval route and the tests read the same rule.
 *
 * The kind shapes are the minimal ones the product chose for now:
 * - `document@1` and `report@1`: non-empty text.
 * - `scorecard@1` and `decision@1`: non-empty text whose last fenced ```json block parses to an object.
 * A skill with no kind keeps only the loose check.
 */
import { isInteractiveTaskDraft } from '../../../shared/utils/playbookAgentTask';
import { GITHUB_ISSUES_KIND, parseGitHubIssueProposal } from '../githubIssueProposal';
import { DELIVERY_DOCUMENTS_KIND, parseDeliveryDocuments } from '../playbookDeliveryDocuments';
import { splitProposalMarker } from './proposalMarker';

/** What a suspended interactive Agent task remembers between turns. */
export interface InteractiveStepDraft {
  threadId: string;
  assigneeUserId: string;
  handoffToGate?: string;
  awaitingFirstReply?: boolean;
  turnCount: number;
  rejectedRevisions: number;
  proposalText: string | null;
  proposalReportMd?: string | null;
  proposalOutcome: string | null;
  proposalOk: boolean;
  proposalReason: string | null;
  kind: string | null;
  outcomes: string[];
  lastTurnError: string | null;
}

export function isInteractiveStepDraft(value: unknown): value is InteractiveStepDraft {
  return isInteractiveTaskDraft(value);
}

/** A finished turn updates the draft and leaves the step suspended. A failed turn does not count. */
export function draftAfterTurn(input: {
  draft: InteractiveStepDraft;
  reply: { text: string; outcome?: string } | null;
  failedReason?: string;
}): InteractiveStepDraft {
  if (input.failedReason) {
    return { ...input.draft, lastTurnError: input.failedReason };
  }
  // Only a reply that ends with the marker line is a proposal. Any other reply is the agent asking
  // or talking, so there is nothing to approve until a later turn carries the marker.
  const { marked, text } = splitProposalMarker(input.reply?.text ?? '');
  if (!marked || input.draft.awaitingFirstReply) {
    return {
      ...input.draft,
      turnCount: input.draft.turnCount + 1,
      proposalText: null,
      ...(input.draft.proposalReportMd ? { proposalReportMd: null } : {}),
      proposalOutcome: null,
      proposalOk: false,
      proposalReason: marked && input.draft.awaitingFirstReply ? 'Describe your requirement in the chat before sending a proposal for review.' : null,
      lastTurnError: null,
    };
  }
  const outcome = input.reply?.outcome;
  const check = checkInteractiveProposal({
    text,
    outcome,
    outcomes: input.draft.outcomes,
    kind: input.draft.kind,
  });
  return {
    ...input.draft,
    turnCount: input.draft.turnCount + 1,
    proposalText: text,
    ...(input.draft.kind === DELIVERY_DOCUMENTS_KIND ? {
      proposalReportMd: check.ok ? handoffProposalOutput(text, input.draft.kind).reportMd : null,
    } : {}),
    proposalOutcome: outcome ?? null,
    proposalOk: check.ok,
    proposalReason: check.ok ? null : check.reason,
    lastTurnError: null,
  };
}

export type InteractiveProposalCheck = { ok: true } | { ok: false; reason: string };

const JSON_KIND_OUTPUT = new Set(['scorecard@1', 'decision@1', GITHUB_ISSUES_KIND, DELIVERY_DOCUMENTS_KIND]);

/** The last fenced json block in the text, or null when there is none. */
function lastJsonBlock(text: string): string | null {
  const blocks = [...text.matchAll(/```json\s*\n([\s\S]*?)\n```/g)];
  return blocks.length > 0 ? blocks[blocks.length - 1][1] : null;
}

/** Keep the proposal readable at the gate and pass its validated JSON text to a connector. */
export function handoffProposalOutput(text: string, kind: string | null): { output: string; reportMd?: string } {
  const json = kind && JSON_KIND_OUTPUT.has(kind) ? lastJsonBlock(text) : null;
  if (json !== null && kind === DELIVERY_DOCUMENTS_KIND) {
    const files = parseDeliveryDocuments(json);
    return {
      output: JSON.stringify({ files }),
      reportMd: files.map(({ path, markdown }) => `**File: \`${path}\`**\n\n${markdown}`).join('\n\n---\n\n'),
    };
  }
  return json === null ? { output: text } : { output: json.trim(), reportMd: text };
}

/**
 * Whether a proposal may resume the step.
 *
 * `outcomes` is the step's declared outcome list. When the step declares one, the agent's picked
 * outcome must be on it; a step with no outcomes accepts no outcome at all.
 */
export function checkInteractiveProposal(input: {
  text: string;
  outcome?: string;
  outcomes?: readonly string[];
  kind: string | null;
}): InteractiveProposalCheck {
  if (!input.text.trim()) {
    return { ok: false, reason: 'The proposal is empty.' };
  }

  if (input.outcomes && input.outcomes.length > 0) {
    if (!input.outcome || !input.outcomes.includes(input.outcome)) {
      return {
        ok: false,
        reason: `The proposal must pick one of: ${input.outcomes.join(', ')}.`,
      };
    }
  }

  if (input.kind && JSON_KIND_OUTPUT.has(input.kind)) {
    const block = lastJsonBlock(input.text);
    if (block === null) {
      return { ok: false, reason: `A ${input.kind} proposal needs a final json block.` };
    }
    if (input.kind === GITHUB_ISSUES_KIND || input.kind === DELIVERY_DOCUMENTS_KIND) {
      try {
        if (input.kind === GITHUB_ISSUES_KIND) parseGitHubIssueProposal(block);
        else parseDeliveryDocuments(block);
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(block);
    } catch {
      return { ok: false, reason: `The final json block of a ${input.kind} proposal does not parse.` };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, reason: `The final json block of a ${input.kind} proposal must be an object.` };
    }
  }

  return { ok: true };
}
