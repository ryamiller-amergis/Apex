import { decisionLayout, type DecisionDocument } from '../../../shared/types/intakeDecisionPreview';
import type { ProductProposalContent } from '../../../shared/types/productRequestProposal';
import { savedDelivery } from '../../../shared/utils/intakeDecision';
import { proposalCostTotal } from '../../../shared/utils/productRequestProposal';

type Option = DecisionDocument['options'][number];
type Section = DecisionDocument['sections'][number];
type Layout = NonNullable<DecisionDocument['layout']>;
const defaultLayout: Layout = [
  'kpis',
  'action',
  'sensitivity',
  'costs',
  'options',
  'capabilityFit',
  'architecture',
  'blueprint',
  'requirements',
  'section1',
  'section2',
  'section3',
  'section4',
];

export function ownershipCost({ setup, annual, basis, currency }: Option, years: 1 | 3) {
  if (setup?.length !== 2 || annual?.length !== 2) return null;
  return proposalCostTotal(
    {
      oneTimeCost: {
        status: 'estimated',
        basis,
        range: { currency, min: setup[0], max: setup[1] },
      },
      recurringCost: {
        status: 'estimated',
        basis,
        range: { currency, min: annual[0], max: annual[1], interval: 'yearly' },
      },
    },
    years,
  );
}

function costLabel(range: number[], currency: string) {
  if (
    !/^[A-Z]{3}$/.test(currency) ||
    range?.length !== 2 ||
    !range.every(Number.isFinite) ||
    range[0] < 0 ||
    range[1] < range[0]
  )
    return 'Not priced';
  const [low, high] = range.map((value) => value.toLocaleString('en-US'));
  return `${currency} ${low === high ? low : `${low}–${high}`}`;
}

// Some OpenUI text fields also parse Markdown. Keep links in the verified React source list only.
const literal = (text: string) =>
  JSON.stringify(
    text
      .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
      .replace(/[<>[\]`]/g, '')
      .replace(/(?:https?:\/\/|www\.)\S+/gi, '(link omitted)')
      .replace(/@/g, '＠'),
  );
const list = (values: string[]) => `[${values.map(literal).join(',')}]`;
const table = (columns: [string, string[]][]) =>
  `Table([${columns.map(([title, values]) => `Col(${literal(title)},${list(values)})`).join(',')}])`;
const heading = (value: string) => `TextContent(${literal(value)},"large-heavy")`;
function details(items: [string, string][], tabs = false) {
  const [group, item] = tabs ? ['Tabs', 'TabItem'] : ['Accordion', 'AccordionItem'];
  const rows = items.map(([title, text], i) => `${item}("row${i}",${literal(title)},[TextContent(${literal(text)})])`);
  return `${group}([${rows.join(',')}])`;
}

function costs(options: Option[], years: 1 | 3, chart: boolean) {
  const blocks = [heading('Cost and time to first value')];
  const totals = options.map((option) => ownershipCost(option, years));
  const comparable = totals.flatMap((cost, i) => (cost ? [{ ...cost, name: options[i].name }] : []));
  if (chart && comparable.length > 1 && new Set(comparable.map((entry) => entry.currency)).size === 1) {
    const labels = list(comparable.map((entry) => entry.name));
    const low = JSON.stringify(comparable.map((entry) => entry.min));
    const high = JSON.stringify(comparable.map((entry) => entry.max));
    const title = literal(`${years}-year cost · ${comparable[0].currency}`);
    blocks.push(`HorizontalBarChart(${labels},[Series("Low",${low}),Series("High",${high})],"grouped",${title})`);
  }
  const hasFit = options.some((option) => option.weightedFit?.trim());
  blocks.push(
    table([
      ['Approach', options.map((option) => `${option.path} · ${option.name}`)],
      ...(hasFit ? [['Weighted fit', options.map((option) => option.weightedFit?.trim() || '—')] as [string, string[]]] : []),
      ['First value', options.map((option) => option.time)],
      ['Setup', options.map((option) => costLabel(option.setup, option.currency))],
      ['Annual', options.map((option) => costLabel(option.annual, option.currency))],
      [
        `${years}-year total`,
        totals.map((cost) => (cost ? costLabel([cost.min, cost.max], cost.currency) : 'Not priced')),
      ],
    ]),
  );
  return blocks;
}

function sectionBlocks(section?: Section) {
  const items = section?.items?.slice(0, 6);
  if (!section || !items?.length) return [];
  const title = heading(section.title);
  if (section.kind === 'matrix') {
    return [
      title,
      table([
        ['Consideration', items.map((item) => item.label)],
        ['Assessment', items.map((item) => item.detail)],
      ]),
    ];
  }
  if (section.kind === 'checks') {
    return [title, details(items.map((item) => [item.label, item.detail]))];
  }
  const [group, row] = section.kind === 'list' ? ['ListBlock', 'ListItem'] : ['Steps', 'StepsItem'];
  const rows = items.map((item) => `${row}(${literal(item.label)},${literal(item.detail)})`);
  return [title, `${group}([${rows.join(',')}])`];
}

function range(min: number, max: number, unit: 'week' | 'person-hour') {
  const low = min.toLocaleString('en-US');
  if (min === max) return `${low} ${unit}${min === 1 ? '' : 's'}`;
  return `${low}–${max.toLocaleString('en-US')} ${unit}s`;
}

function deliveryBlocks(plan: NonNullable<ReturnType<typeof savedDelivery>>) {
  const { milestones, mvp, launch, developers, contingency } = plan;
  const hasLaunch = milestones.some((stage) => stage.release === 'Launch');
  const totals = hasLaunch ? [mvp, launch] : [mvp];
  const team = developers === 1 ? '1 developer' : '2 developers';
  const rows = milestones.map((stage, index) => {
    const title = `${stage.release} · ${stage.phase} · ${range(stage.hours, stage.upperHours, 'person-hour')}`;
    const duration = (i: number) => range(stage.weeks[i], stage.upperWeeks[i], 'week');
    const lines = [
      `Deliverables: ${stage.deliverables.join(' · ')}`,
      `Dependency: ${stage.dependency}`,
      `Acceptance: ${stage.acceptance}`,
      `1 developer: ${duration(0)} · 2 developers: ${duration(1)}`,
      `Base hours: Development ${stage.development} · Integration ${stage.integration} · ` +
        `Migration ${stage.migration} · Testing ${stage.testing} · Product ${stage.product}`,
    ];
    if (stage.waitWeeks) lines.push(`External wait included: ${range(stage.waitWeeks, stage.waitWeeks, 'week')}`);
    const content = lines.map((line) => `TextContent(${literal(line)})`);
    return `AccordionItem("milestone${index}",${literal(title)},[${content.join(',')}])`;
  });
  return [
    heading('Delivery milestones'),
    table([
      ['Cumulative scope', hasLaunch ? ['Through MVP', 'Through launch'] : ['Through MVP']],
      ['Effort', totals.map((total) => range(total.hours, total.upperHours, 'person-hour'))],
      ['1 developer', totals.map(({ weeks }) => range(weeks[0].min, weeks[0].max, 'week'))],
      ['2 developers', totals.map(({ weeks }) => range(weeks[1].min, weeks[1].max, 'week'))],
    ]),
    `TextContent(${literal(`Plan: ${team} · ${contingency}% effort reserve. Totals exclude later work.`)})`,
    `Accordion([${rows.join(',')}])`,
  ];
}

export function decisionOpenUi(brief: DecisionDocument, years: 1 | 3, proposal?: ProductProposalContent | null) {
  const options = brief.options.slice(0, 5);
  const plan = savedDelivery(proposal);
  const blocks: string[] = [];
  const layout = decisionLayout.parse(brief.layout) ?? [];
  // The first choice wins. Append any missing content once, including sections from older briefs.
  const rendered = new Set<string>();
  for (const block of [...layout, ...defaultLayout]) {
    const slot = block === 'optionTabs' ? 'options' : block === 'costTable' ? 'costs' : block;
    if (rendered.has(slot)) continue;
    rendered.add(slot);
    if (slot === 'kpis') {
      const kpis = brief.kpis?.slice(0, 6);
      if (!kpis?.length) continue;
      blocks.push(
        heading('Key metrics and milestones'),
        table([
          ['Metric', kpis.map((item) => item.label)],
          ['Value', kpis.map((item) => item.value)],
          ['Context', kpis.map((item) => item.detail)],
        ]),
      );
    } else if (slot === 'action') {
      if (!brief.action.trim() && !brief.success.trim()) continue;
      const title = literal(brief.owner.trim() ? `First move · ${brief.owner}` : 'Next step');
      const description = literal(brief.success.trim() ? `${brief.action} Success: ${brief.success}` : brief.action);
      blocks.push(`TextCallout("info",${title},${description})`);
    } else if (slot === 'sensitivity') {
      if (!brief.changeIf.trim()) continue;
      const condition = literal(brief.changeIf.trim());
      blocks.push(`TextCallout("neutral","What would change the decision?",${condition})`);
    } else if (slot === 'options') {
      if (!options.length) continue;
      blocks.push(
        heading('Tradeoffs and estimate basis'),
        details(
          options.map((item) => [
            item.weightedFit?.trim() ? `${item.name} (${item.weightedFit.trim()})` : item.name,
            `${item.benefit} Tradeoff: ${item.tradeoff} Basis: ${item.basis}`,
          ]),
          block === 'optionTabs',
        ),
      );
    } else if (slot === 'costs') {
      if (options.length && !['Review', 'Decline'].includes(options[0].path)) {
        blocks.push(...costs(options, years, block === 'costs'));
      }
    } else if (slot === 'capabilityFit') {
      const fit = brief.capabilityFit;
      const areas = fit?.areas?.slice(0, 12);
      if (!fit || !areas?.length) continue;
      const labels = list(areas.map((a) => a.name));
      const scores = JSON.stringify(areas.map((a) => Math.max(0, Math.min(100, Math.round(a.fitPercent)))));
      blocks.push(
        heading(fit.title || 'Weighted fit by capability area'),
        `HorizontalBarChart(${labels},[Series("Weighted fit %",${scores})],"grouped",${literal(fit.title || 'Weighted fit %')})`,
        table([
          ['Capability area', areas.map((a) => a.name)],
          ['Weighted fit', areas.map((a) => `${Math.round(a.fitPercent)}%`)],
          ['Score', areas.map((a) => a.weightedScore)],
        ]),
      );
    } else if (slot === 'architecture') {
      const architecture = plan?.architecture;
      if (architecture?.length) {
        blocks.push(
          heading('Proposed high-level architecture'),
          table([
            ['Component', architecture.map((row) => row.component)],
            ['Purpose', architecture.map((row) => row.purpose)],
          ]),
        );
        continue;
      }
      const arch = brief.architecture;
      const layers = arch?.layers?.slice(0, 12);
      if (!arch || (!arch.summary.trim() && !layers?.length)) continue;
      blocks.push(heading('Proposed high-level architecture'));
      if (arch.summary.trim()) {
        blocks.push(`TextCallout("neutral","System context and data flow",${literal(arch.summary)})`);
      }
      if (layers?.length) {
        blocks.push(
          table([
            ['Layer', layers.map((l) => l.layer)],
            ['Selected technology', layers.map((l) => l.technology)],
            ['Responsibilities', layers.map((l) => l.responsibilities)],
            ['Engineering guardrails', layers.map((l) => l.guardrails)],
          ]),
        );
      }
    } else if (slot === 'blueprint') {
      const groups = brief.blueprint?.slice(0, 6).filter((g) => g.items.length > 0);
      if (!groups?.length) continue;
      const tabs = groups.map((group, i) => {
        const items = group.items.slice(0, 10).map((item) => `ListItem(${literal(item.label)},${literal(item.detail)})`);
        return `TabItem("bp${i}",${literal(group.title)},[ListBlock([${items.join(',')}])])`;
      });
      blocks.push(heading('Developer blueprint'), `Tabs([${tabs.join(',')}])`);
    } else if (slot === 'requirements') {
      const coverage = plan?.coverage;
      if (coverage?.length) {
        blocks.push(
          heading('Requirements coverage and gaps'),
          table([
            ['Requirement', coverage.map((row) => row.requirement)],
            ['Phase', coverage.map((row) => row.phase)],
            ['Gap', coverage.map((row) => row.gap.trim() || '—')],
          ]),
        );
        continue;
      }
      const reqs = brief.requirements?.slice(0, 60);
      if (!reqs?.length) continue;
      blocks.push(
        heading(`Requirement implementation blueprint (${reqs.length})`),
        table([
          ['Area', reqs.map((r) => r.area)],
          ['Requirement', reqs.map((r) => r.requirement)],
          ['Wt', reqs.map((r) => r.weight)],
          ['Fit', reqs.map((r) => r.fit)],
          ['Phase', reqs.map((r) => r.phase)],
          ['Owning layer', reqs.map((r) => r.layer)],
          ['Implementation plan', reqs.map((r) => r.plan)],
        ]),
      );
    } else if (slot === 'section2' && plan) {
      // The saved draft reserves section 2 for delivery phases.
      blocks.push(...deliveryBlocks(plan));
    } else {
      blocks.push(...sectionBlocks(brief.sections?.[Number(slot.slice('section'.length)) - 1]));
    }
  }
  return [
    `root = Card([${blocks.map((_, i) => `block${i}`).join(',')}])`,
    ...blocks.map((block, i) => `block${i} = ${block}`),
  ].join('\n');
}
