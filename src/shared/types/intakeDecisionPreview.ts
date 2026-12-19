import { z } from 'zod';

// These are content references, never OpenUI source. Keep the schema compatible with Bedrock structured output.
export const decisionLayout = z
  .array(
    z.enum([
      'kpis',
      'options',
      'optionTabs',
      'costs',
      'costTable',
      'capabilityFit',
      'architecture',
      'blueprint',
      'requirements',
      'action',
      'sensitivity',
      'section1',
      'section2',
      'section3',
      'section4',
    ]),
  )
  .refine((blocks) => blocks.length <= 12)
  .optional()
  .catch(undefined);

export const DECISION_LAYOUT_PROMPT = `Compose layout as an ordered array of block names. Lead with what matters most for this decision.
Choose "options" for expandable tradeoffs or "optionTabs" to inspect alternatives one at a time.
Choose "costs" for a comparison chart and table when prices drive the decision, or "costTable" for the table alone.
Include "kpis" for headline metrics and milestones when supported by the evidence.
Include "capabilityFit" for a weighted-fit chart by capability area when a requirements workbook is present.
Include "architecture" for a layered tech stack with responsibilities and guardrails on complex builds or hybrid proposals.
Include "blueprint" for data model, workflow lifecycle, and integration contracts on complex proposals.
Include "requirements" for a requirement-by-requirement implementation plan when a requirements workbook is present.
Include "action" (owner, action, success) and "sensitivity" (changeIf).
Interleave "section1" through "section4" where useful, matching the 1-based positions of actual sections.
Use section kind "list" for ranked priorities, "steps" for a sequence, "matrix" for fit, "checks" for expandable risks.
Include each block once. Example for two sections: ["action","section1","optionTabs","costs","sensitivity","section2"].
The app supplies the headline, reason, metrics, period switch, totals and sources. Do not send markup, links or OpenUI code.`;

const option = z.strictObject({
  name: z.string(),
  path: z.enum(['Reuse', 'Build', 'Buy', 'Rent', 'Hybrid', 'Defer']),
  time: z.string(),
  benefit: z.string(),
  tradeoff: z.string(),
  weightedFit: z.string().optional(),
  currency: z.string(),
  setup: z.array(z.number()),
  annual: z.array(z.number()),
  basis: z.string(),
});

const kpi = z.strictObject({
  label: z.string(),
  value: z.string(),
  detail: z.string(),
});

const capabilityFit = z.strictObject({
  title: z.string(),
  areas: z.array(z.strictObject({
    name: z.string(),
    fitPercent: z.number(),
    weightedScore: z.string(),
  })),
});

const architecture = z.strictObject({
  summary: z.string(),
  layers: z.array(z.strictObject({
    layer: z.string(),
    technology: z.string(),
    responsibilities: z.string(),
    guardrails: z.string(),
  })),
});

const blueprintGroup = z.strictObject({
  title: z.string(),
  items: z.array(z.strictObject({ label: z.string(), detail: z.string() })),
});

const requirementRow = z.strictObject({
  area: z.string(),
  requirement: z.string(),
  weight: z.string(),
  fit: z.string(),
  phase: z.string(),
  layer: z.string(),
  plan: z.string(),
});

export const decisionDocument = z.strictObject({
  recommendation: z.string(),
  reason: z.string(),
  changeIf: z.string(),
  kpis: z.array(kpi).optional(),
  options: z.array(option),
  capabilityFit: capabilityFit.optional(),
  architecture: architecture.optional(),
  blueprint: z.array(blueprintGroup).optional(),
  requirements: z.array(requirementRow).optional(),
  layout: decisionLayout,
  sections: z.preprocess(
    (value) => (Array.isArray(value) ? value : []),
    z.array(
      z.strictObject({
        kind: z.enum(['steps', 'matrix', 'checks', 'list']),
        title: z.string(),
        items: z.array(z.strictObject({ label: z.string(), detail: z.string() })),
      }),
    ),
  ),
  owner: z.string(),
  action: z.string(),
  success: z.string(),
  citations: z.array(z.strictObject({ id: z.string(), finding: z.string() })),
});

// Saved drafts can describe an open decision or an unclassified alternative.
// Keep those display labels out of the model's decisionDocument schema.
type ModelOption = z.infer<typeof option>;
type DisplayOption = Omit<ModelOption, 'path'> & {
  path: ModelOption['path'] | 'Review' | 'Decline' | 'Alternative';
};
export type DecisionDocument = Omit<z.infer<typeof decisionDocument>, 'options'> & {
  options: DisplayOption[];
};
export interface DecisionPreview {
  document: DecisionDocument;
  sources: Array<{ id: string; label: string; excerpt: string; url?: string }>;
  warnings: string[];
  files: string[];
}
