import { z } from 'zod';
import { deliveryPlanSchema } from '../../../shared/utils/deliveryPlan';
import { DURATION_UNITS, PROPOSAL_RECOMMENDATIONS, RECURRING_COST_INTERVALS } from '../../../shared/types/productRequestProposal';

// Keep the harness tool contract independent of the evaluation runner and file readers.
const TEXT = { type: 'string' };
const TEXT_LIST = { type: 'array', items: TEXT };
const RANGE_BASE = { min: { type: 'number', minimum: 0 }, max: { type: 'number', minimum: 0 } };

function estimateSchema(fields: Record<string, unknown>): Record<string, unknown> {
  const properties = { ...RANGE_BASE, ...fields };
  const range = { type: 'object', additionalProperties: false, required: Object.keys(properties), properties };
  return {
    oneOf: [
      {
        type: 'object', additionalProperties: false,
        required: ['status', 'range', 'basis'],
        properties: { status: { const: 'estimated' }, range, basis: TEXT },
      },
      { type: 'object', additionalProperties: false, required: ['status', 'missing'], properties: { status: { const: 'not-estimated' }, missing: TEXT } },
      { type: 'object', additionalProperties: false, required: ['status', 'reason'], properties: { status: { const: 'not-applicable' }, reason: TEXT } },
    ],
  };
}

export const ESTIMATE_DEFINITIONS = {
  deliveryTime: estimateSchema({ unit: { enum: [...DURATION_UNITS] } }),
  oneTimeCost: estimateSchema({ currency: TEXT }),
  recurringCost: estimateSchema({ currency: TEXT, interval: { enum: [...RECURRING_COST_INTERVALS] } }),
};
const ESTIMATE_FIELDS = Object.fromEntries(
  Object.keys(ESTIMATE_DEFINITIONS).map((name) => [name, { $ref: `#/$defs/${name}` }]),
);

// The full-proposal reader strips extra row metadata in validateProposal.
// Chat edits must instead reject unknown fields before merging into a saved draft.
const fields = (additionalProperties: boolean) => ({
  delivery: z.toJSONSchema(deliveryPlanSchema),
  outcome: TEXT,
  recommendation: { enum: [...PROPOSAL_RECOMMENDATIONS] },
  rationale: TEXT,
  scopeIncluded: TEXT_LIST,
  scopeExcluded: TEXT_LIST,
  phases: {
    type: 'array',
    items: { type: 'object', additionalProperties, required: ['name', 'deliverables'], properties: { name: TEXT, deliverables: TEXT_LIST } },
  },
  dependencies: TEXT_LIST,
  risks: TEXT_LIST,
  projectDecision: {
    type: 'object', additionalProperties,
    required: ['decision', 'reason'],
    properties: { decision: { enum: ['new-project', 'no-new-project'] }, reason: TEXT },
  },
  ...ESTIMATE_FIELDS,
  assumptions: TEXT_LIST,
  nextStep: TEXT,
  actionOwner: TEXT,
  successCriteria: TEXT,
  solutionName: TEXT,
  summary: TEXT,
  highlights: {
    type: 'array',
    items: { type: 'object', additionalProperties, required: ['label', 'value'], properties: { label: TEXT, value: TEXT } },
  },
  options: {
    type: 'array',
    items: {
      type: 'object', additionalProperties, required: ['name', 'benefit', 'tradeoff'],
      properties: { name: TEXT, kind: TEXT, benefit: TEXT, tradeoff: TEXT, ...ESTIMATE_FIELDS },
    },
  },
  approach: {
    type: 'array',
    items: { type: 'object', additionalProperties, required: ['name', 'description'], properties: { name: TEXT, description: TEXT } },
  },
});

export const PROPOSAL_SCHEMA = {
  type: 'object',
  required: [
    'outcome', 'recommendation', 'rationale', 'scopeIncluded', 'scopeExcluded', 'phases', 'dependencies', 'risks',
    'projectDecision', 'deliveryTime', 'oneTimeCost', 'recurringCost', 'assumptions', 'nextStep',
  ],
  properties: fields(true),
};

export const PROPOSAL_EDIT_SCHEMA = {
  type: 'object',
  $defs: ESTIMATE_DEFINITIONS,
  additionalProperties: false,
  required: ['instruction', 'changes'],
  properties: {
    instruction: { type: 'string', minLength: 1, maxLength: 2000 },
    changes: { type: 'object', minProperties: 1, additionalProperties: false, properties: fields(false) },
  },
};
