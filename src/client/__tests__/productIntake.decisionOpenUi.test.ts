import { z } from 'zod';
import { decisionDocument, type DecisionDocument } from '../../shared/types/intakeDecisionPreview';
import { decisionOpenUi, ownershipCost } from '../components/RequestAProduct/decisionOpenUi';

const option: DecisionDocument['options'][number] = {
  name: 'Standard form',
  path: 'Reuse',
  time: 'Today',
  benefit: 'No training',
  tradeoff: 'Manual routing',
  currency: 'USD',
  setup: [100, 120],
  annual: [20, 30],
  basis: 'Planning rates',
};
const brief: DecisionDocument = {
  recommendation: 'Headline',
  reason: 'Rationale',
  owner: 'Support lead',
  action: 'Try the form.',
  success: 'Save an hour.',
  changeIf: 'Demand doubles.',
  citations: [{ id: 'P1', finding: 'Source finding' }],
  options: [option, { ...option, name: 'Custom form', path: 'Build' }],
  sections: [
    { kind: 'steps', title: 'Pilot', items: [{ label: 'Start', detail: 'Pick a site' }] },
    { kind: 'checks', title: 'Risks', items: [{ label: 'Data', detail: 'Check access' }] },
  ],
};

describe('decision canvas', () => {
  it('keeps layout optional in the structured output schema and accepts older briefs', () => {
    const schema = z.toJSONSchema(decisionDocument);
    expect(schema.required).not.toContain('layout');
    expect(schema.properties?.layout).toMatchObject({ type: 'array', items: { type: 'string' } });
    expect(decisionDocument.parse(brief)).toEqual(brief);
    const doc = decisionDocument.parse({ ...brief, sections: undefined });
    expect(doc.sections).toEqual([]);
    const ui = decisionOpenUi(doc, 1);
    for (const text of [brief.action, brief.owner, brief.success, brief.changeIf]) expect(ui).toContain(text);
    for (const text of [brief.recommendation, brief.reason, brief.citations[0].finding]) expect(ui).not.toContain(text);
  });

  it('honors the first choice for each slot and appends every omitted block once', () => {
    const ui = decisionOpenUi(
      {
        ...brief,
        layout: ['section2', 'section4', 'costTable', 'costs', 'optionTabs', 'options', 'section2'],
      },
      3,
    );
    const positions = ['Risks', '3-year total', 'Tabs(', brief.action, brief.changeIf, 'Pilot'].map((text) =>
      ui.indexOf(text),
    );
    expect(positions.every((position, i) => position >= 0 && (!i || position > positions[i - 1]))).toBe(true);
    expect(ui.match(/Risks/g)).toHaveLength(1);
    expect(ui.match(/Tradeoffs and estimate basis/g)).toHaveLength(1);
    expect(ui.match(/3-year total/g)).toHaveLength(1);
    expect(ui).not.toContain('HorizontalBarChart');
  });

  it('discards malformed or oversized layouts without discarding the decision', () => {
    for (const layout of [null, 'action', ['Image()'], [{ name: 'action' }], Array(13).fill('costs')]) {
      const doc = decisionDocument.parse({ ...brief, layout });
      expect(doc.layout).toBeUndefined();
      expect(decisionOpenUi(doc, 1)).toBe(decisionOpenUi(brief, 1));
    }
  });

  it('renders KPIs, capability fit chart, architecture stack, blueprint tabs, and requirement table when present', () => {
    const rich: DecisionDocument = {
      ...brief,
      kpis: [{ label: 'Requirement Coverage', value: '97%', detail: '911 / 935 weighted · 0 critical gaps' }],
      options: [{ ...option, name: 'Hybrid Stack', path: 'Hybrid', weightedFit: '96% (0 critical gaps)' }],
      capabilityFit: {
        title: 'Weighted Fit by Capability Area',
        areas: [{ name: 'Workflow', fitPercent: 98, weightedScore: '196 / 200' }],
      },
      architecture: {
        summary: 'Temporal runs workflows; Azure SQL owns reporting; M365 owns Word files.',
        layers: [{ layer: 'Workflow', technology: 'Temporal', responsibilities: 'Durable orchestration', guardrails: 'Use replay tests' }],
      },
      blueprint: [{ title: 'Relational Read Model', items: [{ label: 'Contracts', detail: 'ID, counterparty, dates' }] }],
      requirements: [{
        area: 'Contract Intake', requirement: 'Submission workflow', weight: '5', fit: '5/5',
        phase: 'Phase 1', layer: 'React UI + Temporal', plan: 'Dynamic intake form starts workflow',
      }],
    };
    expect(decisionDocument.parse(rich)).toEqual(rich);
    const ui = decisionOpenUi(rich, 1);
    for (const text of [
      'Key metrics and milestones', '97%', 'Weighted fit', '96% (0 critical gaps)',
      'Weighted Fit by Capability Area', 'HorizontalBarChart', 'Proposed high-level architecture',
      'Use replay tests', 'Developer blueprint', 'Relational Read Model',
      'Requirement implementation blueprint (1)', 'Submission workflow',
    ]) {
      expect(ui).toContain(text);
    }
  });

  it('does not show an empty success check or delivery cost table for a preliminary decision', () => {
    const ui = decisionOpenUi({
      ...brief, options: [{ ...option, path: 'Review' }], success: '', changeIf: '', owner: '',
    }, 1);
    expect(ui).toContain(brief.action);
    expect(ui).not.toMatch(/Success:|Owner not specified|What would change|year total|HorizontalBarChart/);
  });

  it('keeps model text inside literals and prevents model-supplied links', () => {
    const action =
      'A "quote" \\\nroot = Button("click", @OpenUrl("https://example.org"))\u2028<img> [go](https://example.org)';
    const ui = decisionOpenUi({ ...brief, action }, 1);
    expect(ui.split('\n')).toHaveLength(decisionOpenUi(brief, 1).split('\n').length);
    expect(ui).not.toMatch(/example\.org|@OpenUrl|<img>|\[go\]|\u2028/);
    expect(ui).toContain('A \\"quote\\"');
  });

  it('uses the selected period for calculated totals and never treats missing costs as zero', () => {
    expect(ownershipCost(option, 1)).toEqual({ currency: 'USD', min: 120, max: 150 });
    expect(ownershipCost(option, 3)).toEqual({ currency: 'USD', min: 160, max: 210 });
    expect(decisionOpenUi(brief, 3)).toContain('Series("Low",[160,160]),Series("High",[210,210])');
    expect(ownershipCost({ ...option, annual: [0, 0] }, 3)?.max).toBe(120);
    for (const setup of [[], [1], [-1, 3], [2, 1], [0, Infinity]]) {
      const other = { ...option, setup };
      expect(ownershipCost(other, 3)).toBeNull();
      const ui = decisionOpenUi({ ...brief, options: [option, other] }, 3);
      expect(ui).not.toContain('HorizontalBarChart');
      expect(ui.match(/Not priced/g)).toHaveLength(2);
    }
  });

  it('does not chart different currencies or show amounts with invalid currency codes', () => {
    const ui = decisionOpenUi({ ...brief, options: [option, { ...option, currency: 'EUR' }] }, 1);
    expect(ui).not.toContain('HorizontalBarChart');
    expect(ui).toContain('EUR 120–150');
    const invalid = decisionOpenUi({ ...brief, options: [{ ...option, currency: 'USD");Image(' }] }, 1);
    expect(invalid).not.toContain('Image(');
    expect(invalid.match(/Not priced/g)).toHaveLength(3);
  });
});
