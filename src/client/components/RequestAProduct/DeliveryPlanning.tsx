import React, { useState } from 'react';
import {
  budgetUsd, calendarWindow, compareTarget, estimateDelivery, planningRatesSchema, resourcePrice,
  WEEKLY_ENGINEERING_HOURS, WEEKLY_PRODUCT_HOURS,
  type DeliveryPlan, type PlanningRates,
} from '../../../shared/utils/deliveryPlan';
import { useSaveProposalDraft, type AdminRequestView } from '../../hooks/useProductRequestAdmin';
import styles from './DecisionStudio.module.css';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
const money = (value: number | null) => value === null ? 'Unpriced' : usd.format(value);
const range = (v: { min: number; max: number } | null) => v ? `${money(v.min)}–${money(v.max)}` : 'Unpriced';
type Draft = NonNullable<AdminRequestView['draft']>;

/** Mount per revision. Local changes are a what-if calculation until explicitly saved. */
export function DeliveryPlanning({ data, draft, plan }: { data: AdminRequestView; draft: Draft; plan: DeliveryPlan }) {
  const save = useSaveProposalDraft(data.id);
  const [rates, setRates] = useState<PlanningRates>(draft.planningRates ?? {});
  const [lines, setLines] = useState(() => plan.resources.map(resource => {
    const quote = resourcePrice(resource, draft.planningRates ?? {});
    return { price: quote?.price?.toString() ?? '', source: quote?.source ?? '' };
  }));
  const [dirty, setDirty] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState('');
  const incomplete = lines.some(line => !!line.price !== !!line.source.trim());
  const pricing = {
    ...rates,
    prices: lines.flatMap(({ price, source }, i) => {
      const { item, unit, monthlyUnits } = plan.resources[i];
      if (!price || !source.trim()) return [];
      return [{
        item, unit, price: Number(price), source: source.trim(),
        ...(Number(price) === 0 && { includedUnits: monthlyUnits }),
      }];
    }),
  };
  const { mvp, launch, setup, monthly, yearly, items, subtotal } = estimateDelivery(plan, pricing);
  const budget = budgetUsd(data.answers.budget);
  const target = typeof data.answers.targetDate === 'string' ? data.answers.targetDate : '';
  const dates = calendarWindow(rates.start, launch.selected, target);
  const firstYear = setup && yearly !== null ? { min: setup.min + yearly, max: setup.max + yearly } : null;
  function updateLine(i: number, patch: Partial<typeof lines[number]>) {
    setDirty(true);
    setSavedNotice(false);
    setLines(old => old.map((line, j) => i === j ? { ...line, ...patch } : line));
  }
  function reset() {
    setRates(draft.planningRates ?? {});
    setLines(plan.resources.map(resource => {
      const quote = resourcePrice(resource, draft.planningRates ?? {});
      return { price: quote?.price?.toString() ?? '', source: quote?.source ?? '' };
    }));
    setDirty(false);
    setSavedNotice(false);
    setError('');
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    setSavedNotice(false);
    const parsed = planningRatesSchema.safeParse(pricing);
    if (!parsed.success || incomplete) {
      setError('Check each amount and its source. Leave both blank for an unknown price.');
      return;
    }
    try {
      await save.mutateAsync({ baseRevision: draft.revision, content: draft.content, planningRates: parsed.data });
      setDirty(false);
      setSavedNotice(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save planning inputs.');
    }
  }
  return (
    <section className={styles.planning} aria-label="Delivery feasibility">
      <h3>Delivery outlook · {plan.platform.toUpperCase()} · {plan.confidence} confidence</h3>
      <p>{plan.basis}</p>
      <dl className={styles.metrics}>
        <div><dt>MVP · {plan.developers === 1 ? '1 developer' : '2 developers'}</dt><dd>{mvp.selected.min}–{mvp.selected.max} weeks</dd></div>
        <div><dt>Engineering to launch</dt><dd>{launch.engineering}–{Math.ceil(launch.engineering * (1 + plan.contingency / 100))} h</dd></div>
        <div><dt>Product / BA · base</dt><dd>{launch.product} h</dd></div>
        <div><dt>Launch window</dt><dd>{launch.selected.min}–{launch.selected.max} weeks</dd></div>
      </dl>
      <p>Capacity: {WEEKLY_ENGINEERING_HOURS} engineering hours/week, +75% with a second developer. Product work runs in parallel at {WEEKLY_PRODUCT_HOURS} hours/week. Sequential phases include external waits.</p>
      <h3>Budget and timing</h3>
      <p>Implementation: <strong>{range(setup)}</strong> · Operating: <strong>{money(monthly)}/month · {money(yearly)}/year</strong></p>
      <p>Implementation plus 12 months: <strong>{range(firstYear)}</strong></p>
      {budget === null ? <p>Confirm a single USD budget to compare costs.</p> :
        <p>Budget {money(budget)} (assuming USD) · Implementation: <strong>{compareTarget(setup, budget)}</strong> · With 12 months: <strong>{compareTarget(firstYear, budget)}</strong></p>}
      <p>Target: {target || 'Not supplied'} · {dates ? `Launch ${dates.earliest} to ${dates.latest} · ${dates.feasibility}` : 'Enter a start date to check the schedule.'}</p>
      <details className={styles.source}>
        <summary>Hosting and operations · {items.filter(row => row.rate).length}/{items.length} priced · Private planning inputs</summary>
        <form onSubmit={submit} onChange={() => { setDirty(true); setSavedNotice(false); }} data-testid="delivery-planning-form">
          <p>These rates stay in the admin review. Leave unknown costs blank.</p>
          <p>For included services, enter 0 and cite the entitlement and available capacity.</p>
          <fieldset disabled={save.isPending}>
            <div className={styles.fields}>
              <label>Start date<input type="date" value={rates.start ?? ''} onChange={e => setRates({ ...rates, start: e.target.value || undefined })} data-testid="delivery-planning-start-date" /></label>
              {(['engineer', 'product', 'extras'] as const).map((key, i) => (
                <label key={key}>{['Engineer / hour', 'Product or BA / hour', 'Other one-time costs'][i]}
                  <input type="number" min="0" step="any" placeholder="Unknown" value={rates[key] ?? ''}
                    onChange={e => setRates({ ...rates, [key]: e.target.value ? Number(e.target.value) : undefined })}
                    data-testid={`delivery-planning-rate-${key}`} />
                </label>
              ))}
            </div>
            <p>Enter 0 for other one-time costs only if none apply. The reserve applies to labor.</p>
            {!items.length && <p>Ask Apex to identify operating resources and monthly usage.</p>}
            {items.map(({ item, category, unit, monthlyUnits, monthly: cost }, i) => (
              <div className={styles.source} key={item}>
                <strong>{item} · {category}</strong>
                <p>{!(unit === 'month' && monthlyUnits === 1) && `${monthlyUnits.toLocaleString()} × ${unit} · `}{cost === 0 ? 'Included' : money(cost)} / month</p>
                <div className={styles.fields}>
                  <label>USD per {unit}<input type="number" min="0" step="any" placeholder="Unknown" value={lines[i].price}
                    onChange={e => updateLine(i, { price: e.target.value })}
                    data-testid={`delivery-planning-resource-price-${i}`} /></label>
                  <label>Source and date<input maxLength={500} value={lines[i].source} onChange={e => updateLine(i, { source: e.target.value })} data-testid={`delivery-planning-resource-source-${i}`} /></label>
                </div>
                {lines[i].source && <p>{lines[i].source}</p>}
              </div>
            ))}
            {monthly === null && items.some(row => row.rate) && <p>Priced subtotal: {money(subtotal)}/month. Total unknown until all resources have prices.</p>}
            <div className={styles.actions}>
              <button className={styles.primary} type="submit" disabled={!dirty} data-testid="delivery-planning-save-btn">Save planning inputs</button>
              {dirty && <button type="button" onClick={reset} data-testid="delivery-planning-reset-btn">Reset</button>}
            </div>
          </fieldset>
          {savedNotice && <p role="status">Planning inputs saved.</p>}
          {error && <p role="alert">{error}</p>}
        </form>
      </details>
      {dirty && <p className={styles.warning} role="status">Unsaved scenario. Save before asking Apex for an edit. Other sections and the requester preview use the saved rates.</p>}
    </section>
  );
}
