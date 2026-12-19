import React, { useState } from 'react';
import {
  useFieldArray,
  useForm,
  useWatch,
  type Control,
  type UseFormRegister,
} from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  DURATION_UNITS,
  PROPOSAL_RECOMMENDATIONS,
  PROPOSAL_SECTION_LIMITS,
  RECURRING_COST_INTERVALS,
  type CostRange,
  type DurationRange,
  type Estimate,
  type ProductProposalContent,
  type ProposalOption,
  type RecurringCostRange,
} from '../../../shared/types/productRequestProposal';
import {
  emptyProposal,
  validateProposal,
} from '../../../shared/utils/productRequestProposal';
import {
  RECOMMENDATION_LABELS,
  sections,
  type ProposalSection,
} from './ProposalView';
import styles from './RequestAProduct.module.css';

const TEXT_MAX = 4000;
const text = z.string().max(TEXT_MAX, `Use ${TEXT_MAX} characters or fewer.`);
const amount = z
  .string()
  .refine(
    (v) => v.trim() === '' || (Number.isFinite(Number(v)) && Number(v) >= 0),
    'Enter a number of 0 or more.'
  );

const estimateSchema = z.object({
  status: z.enum(['estimated', 'not-estimated', 'not-applicable']),
  min: amount,
  max: amount,
  unit: z.enum(DURATION_UNITS),
  currency: z
    .string()
    .trim()
    .refine(
      (v) => v === '' || /^[A-Za-z]{3}$/.test(v),
      'Use a three-letter currency code.'
    ),
  interval: z.enum(RECURRING_COST_INTERVALS),
  basis: text,
  missing: text,
  reason: text,
});

const formSchema = z.object({
  solutionName: text,
  summary: text,
  highlights: z.array(z.object({ label: text, value: text })),
  options: z.array(
    z.object({
      name: text,
      kind: text,
      benefit: text,
      tradeoff: text,
      deliveryTime: estimateSchema.nullable(),
      oneTimeCost: estimateSchema.nullable(),
      recurringCost: estimateSchema.nullable(),
    })
  ),
  approach: z.array(z.object({ name: text, description: text })),
  outcome: text,
  recommendation: z.enum(PROPOSAL_RECOMMENDATIONS),
  rationale: text,
  scopeIncluded: z.string(),
  scopeExcluded: z.string(),
  phases: z.array(
    z.object({ name: z.string().max(500), deliverables: z.string() })
  ),
  dependencies: z.string(),
  risks: z.string(),
  projectDecision: z.enum(['new-project', 'no-new-project']),
  projectDecisionReason: text,
  deliveryTime: estimateSchema,
  oneTimeCost: estimateSchema,
  recurringCost: estimateSchema,
  assumptions: z.string(),
  nextStep: text,
  actionOwner: text,
  successCriteria: text,
});

type FormValues = z.infer<typeof formSchema>;
type EstimateForm = FormValues['deliveryTime'];
type EstimateKind = 'duration' | 'cost' | 'recurring';
type EstimateField = 'deliveryTime' | 'oneTimeCost' | 'recurringCost';
const estimateFields = [
  ['deliveryTime', 'Delivery time', 'duration'],
  ['oneTimeCost', 'One-time cost', 'cost'],
  ['recurringCost', 'Recurring cost', 'recurring'],
] as const;

const lines = (value: string): string[] =>
  value
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
const joinLines = (items: string[]): string => items.join('\n');

function estimateToForm(
  estimate: Estimate<DurationRange | CostRange | RecurringCostRange>
): EstimateForm {
  const base: EstimateForm = {
    status: estimate.status,
    min: '',
    max: '',
    unit: 'weeks',
    currency: 'USD',
    interval: 'monthly',
    basis: '',
    missing: '',
    reason: '',
  };
  if (estimate.status === 'not-estimated')
    return { ...base, missing: estimate.missing };
  if (estimate.status === 'not-applicable')
    return { ...base, reason: estimate.reason };
  const range = estimate.range as Partial<DurationRange & RecurringCostRange>;
  return {
    ...base,
    min: String(range.min ?? ''),
    max: String(range.max ?? ''),
    unit: range.unit ?? base.unit,
    currency: range.currency ?? base.currency,
    interval: range.interval ?? base.interval,
    basis: estimate.basis,
  };
}

function formToEstimate(
  form: EstimateForm,
  kind: 'duration'
): Estimate<DurationRange>;
function formToEstimate(form: EstimateForm, kind: 'cost'): Estimate<CostRange>;
function formToEstimate(
  form: EstimateForm,
  kind: 'recurring'
): Estimate<RecurringCostRange>;
function formToEstimate(
  form: EstimateForm,
  kind: EstimateKind
): Estimate<DurationRange | CostRange | RecurringCostRange> {
  if (form.status === 'not-estimated')
    return { status: 'not-estimated', missing: form.missing.trim() };
  if (form.status === 'not-applicable')
    return { status: 'not-applicable', reason: form.reason.trim() };
  const min = form.min.trim() === '' ? Number.NaN : Number(form.min);
  const max = form.max.trim() === '' ? Number.NaN : Number(form.max);
  const range =
    kind === 'duration'
      ? { min, max, unit: form.unit }
      : kind === 'cost'
        ? { min, max, currency: form.currency.trim().toUpperCase() }
        : {
            min,
            max,
            currency: form.currency.trim().toUpperCase(),
            interval: form.interval,
          };
  return { status: 'estimated', range, basis: form.basis.trim() };
}

// An omitted estimate is distinct from an explicit "not estimated" with a missing-input note.
function optionToForm(option: ProposalOption): FormValues['options'][number] {
  return {
    ...option,
    kind: option.kind ?? '',
    deliveryTime: option.deliveryTime
      ? estimateToForm(option.deliveryTime)
      : null,
    oneTimeCost: option.oneTimeCost ? estimateToForm(option.oneTimeCost) : null,
    recurringCost: option.recurringCost
      ? estimateToForm(option.recurringCost)
      : null,
  };
}

function toForm(content: ProductProposalContent): FormValues {
  return {
    solutionName: content.solutionName ?? '',
    summary: content.summary ?? '',
    highlights: content.highlights ?? [],
    options: content.options?.map(optionToForm) ?? [],
    approach: content.approach ?? [],
    outcome: content.outcome,
    recommendation: content.recommendation,
    rationale: content.rationale,
    scopeIncluded: joinLines(content.scopeIncluded),
    scopeExcluded: joinLines(content.scopeExcluded),
    phases: content.phases.map((p) => ({
      name: p.name,
      deliverables: joinLines(p.deliverables),
    })),
    dependencies: joinLines(content.dependencies),
    risks: joinLines(content.risks),
    projectDecision: content.projectDecision.decision,
    projectDecisionReason: content.projectDecision.reason,
    deliveryTime: estimateToForm(content.deliveryTime),
    oneTimeCost: estimateToForm(content.oneTimeCost),
    recurringCost: estimateToForm(content.recurringCost),
    assumptions: joinLines(content.assumptions),
    nextStep: content.nextStep,
    actionOwner: content.actionOwner ?? '',
    successCriteria: content.successCriteria ?? '',
  };
}

export function formToProposal(values: FormValues): ProductProposalContent {
  return {
    ...(values.solutionName.trim() && {
      solutionName: values.solutionName.trim(),
    }),
    ...(values.summary.trim() && { summary: values.summary.trim() }),
    ...(values.highlights.length && { highlights: values.highlights }),
    ...(values.options.length && {
      options: values.options.map(
        ({ kind, deliveryTime, oneTimeCost, recurringCost, ...row }) => ({
          ...row,
          ...(kind.trim() && { kind: kind.trim() }),
          ...(deliveryTime && {
            deliveryTime: formToEstimate(deliveryTime, 'duration'),
          }),
          ...(oneTimeCost && {
            oneTimeCost: formToEstimate(oneTimeCost, 'cost'),
          }),
          ...(recurringCost && {
            recurringCost: formToEstimate(recurringCost, 'recurring'),
          }),
        })
      ),
    }),
    ...(values.approach.length && { approach: values.approach }),
    outcome: values.outcome.trim(),
    recommendation: values.recommendation,
    rationale: values.rationale.trim(),
    scopeIncluded: lines(values.scopeIncluded),
    scopeExcluded: lines(values.scopeExcluded),
    phases: values.phases
      .filter((p) => p.name.trim() || p.deliverables.trim())
      .map((p) => ({
        name: p.name.trim(),
        deliverables: lines(p.deliverables),
      })),
    dependencies: lines(values.dependencies),
    risks: lines(values.risks),
    projectDecision: {
      decision: values.projectDecision,
      reason: values.projectDecisionReason.trim(),
    },
    deliveryTime: formToEstimate(values.deliveryTime, 'duration'),
    oneTimeCost: formToEstimate(values.oneTimeCost, 'cost'),
    recurringCost: formToEstimate(values.recurringCost, 'recurring'),
    assumptions: lines(values.assumptions),
    nextStep: values.nextStep.trim(),
    ...(values.actionOwner.trim() && {
      actionOwner: values.actionOwner.trim(),
    }),
    ...(values.successCriteria.trim() && {
      successCriteria: values.successCriteria.trim(),
    }),
  };
}

const EstimateFields: React.FC<{
  name: EstimateField | `options.${number}.${EstimateField}`;
  label: string;
  kind: EstimateKind;
  control: Control<FormValues>;
  register: UseFormRegister<FormValues>;
  onChangeEstimate?: (value: EstimateForm | null) => void;
}> = ({ name, label, kind, control, register, onChangeEstimate }) => {
  const status = useWatch({ control, name: `${name}.status` });
  const id = (field: string) => `proposal-${name}-${field}`;
  if (!status && onChangeEstimate)
    return (
      <button
        type="button"
        className={styles.ghostButton}
        data-testid={`proposal-edit-add-${name}`}
        onClick={() =>
          onChangeEstimate(
            estimateToForm({ status: 'not-estimated', missing: '' })
          )
        }
      >
        Add {label.toLowerCase()}
      </button>
    );
  return (
    <fieldset className={styles.fieldset} data-testid={`proposal-edit-${name}`}>
      <legend className={styles.legend}>{label}</legend>
      <div className={styles.field}>
        <label htmlFor={id('status')}>Estimate</label>
        <select
          id={id('status')}
          data-testid={`proposal-edit-${name}-status`}
          {...register(`${name}.status`)}
        >
          <option value="estimated">Estimated range</option>
          <option value="not-estimated">Not yet estimated</option>
          <option value="not-applicable">Not applicable</option>
        </select>
      </div>
      {status === 'estimated' && (
        <>
          <div className={styles.inlineFields}>
            <div className={styles.field}>
              <label htmlFor={id('min')}>From</label>
              <input
                id={id('min')}
                inputMode="decimal"
                data-testid={`proposal-edit-${name}-min`}
                {...register(`${name}.min`)}
              />
            </div>
            <div className={styles.field}>
              <label htmlFor={id('max')}>To</label>
              <input
                id={id('max')}
                inputMode="decimal"
                data-testid={`proposal-edit-${name}-max`}
                {...register(`${name}.max`)}
              />
            </div>
            {kind === 'duration' ? (
              <div className={styles.field}>
                <label htmlFor={id('unit')}>Unit</label>
                <select
                  id={id('unit')}
                  data-testid={`proposal-edit-${name}-unit`}
                  {...register(`${name}.unit`)}
                >
                  {DURATION_UNITS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className={styles.field}>
                <label htmlFor={id('currency')}>Currency</label>
                <input
                  id={id('currency')}
                  maxLength={3}
                  data-testid={`proposal-edit-${name}-currency`}
                  {...register(`${name}.currency`)}
                />
              </div>
            )}
            {kind === 'recurring' && (
              <div className={styles.field}>
                <label htmlFor={id('interval')}>Every</label>
                <select
                  id={id('interval')}
                  data-testid={`proposal-edit-${name}-interval`}
                  {...register(`${name}.interval`)}
                >
                  <option value="monthly">Month</option>
                  <option value="yearly">Year</option>
                </select>
              </div>
            )}
          </div>
          <div className={styles.field}>
            <label htmlFor={id('basis')}>Basis for the estimate</label>
            <input
              id={id('basis')}
              data-testid={`proposal-edit-${name}-basis`}
              {...register(`${name}.basis`)}
            />
          </div>
        </>
      )}
      {status === 'not-estimated' && (
        <div className={styles.field}>
          <label htmlFor={id('missing')}>What is missing to estimate</label>
          <input
            id={id('missing')}
            data-testid={`proposal-edit-${name}-missing`}
            {...register(`${name}.missing`)}
          />
        </div>
      )}
      {status === 'not-applicable' && (
        <div className={styles.field}>
          <label htmlFor={id('reason')}>Why it does not apply</label>
          <input
            id={id('reason')}
            data-testid={`proposal-edit-${name}-reason`}
            {...register(`${name}.reason`)}
          />
        </div>
      )}
      {onChangeEstimate && (
        <button
          type="button"
          className={styles.ghostButton}
          data-testid={`proposal-edit-remove-${name}`}
          onClick={() => onChangeEstimate(null)}
        >
          Remove {label.toLowerCase()}
        </button>
      )}
    </fieldset>
  );
};

/**
 * Edit the working draft. Saving sends the revision the admin started from; the server refuses
 * a save over a newer draft (REV-01). Lists are one item per line.
 */
export const ProposalEditPanel: React.FC<{
  draft: { revision: number; content: ProductProposalContent } | null;
  section?: ProposalSection;
  previewOnly?: boolean;
  pending: boolean;
  onSave: (content: ProductProposalContent) => Promise<boolean>;
  onCancel: () => void;
  'data-testid'?: string;
}> = ({ draft, pending, onSave, onCancel, section, previewOnly, 'data-testid': testId }) => {
  const [problems, setProblems] = useState<string[]>([]);
  const {
    register,
    control,
    setValue,
    handleSubmit,
    formState: { errors },
  } = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: toForm(draft?.content ?? emptyProposal()),
  });
  const phases = useFieldArray({ control, name: 'phases' });
  const highlights = useFieldArray({ control, name: 'highlights' });
  const options = useFieldArray({ control, name: 'options' });
  const approach = useFieldArray({ control, name: 'approach' });
  const show = (name: ProposalSection) => !section || name === section;

  const submit = handleSubmit(async (values) => {
    const edited = formToProposal(values);
    const content = section && draft ? { ...draft.content } : edited;
    if (section && draft) {
      for (const field of sections[section].fields) {
        if (edited[field] === undefined) delete content[field];
        else Object.assign(content, { [field]: edited[field] });
      }
    }
    if (previewOnly && content.recommendation === 'decline') {
      setProblems(['Return to the review and use Decline request instead.']);
      return;
    }
    if (draft?.content.delivery && !previewOnly) {
      const changedScope = (['recommendation', 'phases', 'scopeIncluded', 'scopeExcluded'] as const)
        .some(key => JSON.stringify(content[key]) !== JSON.stringify(draft.content[key]));
      if (!changedScope) {
        content.delivery = draft.content.delivery;
      } else {
        delete content.delivery;
        if (content.recommendation !== 'decline') {
          const missing = 'Scope changed. Rebuild the delivery plan for updated estimates.';
          content.deliveryTime = { status: 'not-estimated', missing };
          content.oneTimeCost = { status: 'not-estimated', missing };
          content.recurringCost = { status: 'not-estimated', missing };
        }
      }
    }
    const check = validateProposal(content, previewOnly ? 'send' : 'draft');
    if (!check.ok) {
      setProblems(check.errors);
      return;
    }
    setProblems([]);
    await onSave(check.value);
  });

  const fieldErrors = Object.keys(errors).length > 0;

  return (
    <form
      className={styles.form}
      noValidate
      onSubmit={submit}
      data-testid={testId ?? 'proposal-edit-form'}
      aria-label="Edit proposal draft"
    >
      {show('summary') && (
        <>
          <div className={styles.field}>
            <label htmlFor="proposal-solution-name">Solution name</label>
            <input
              id="proposal-solution-name"
              maxLength={500}
              data-testid="proposal-edit-solution-name"
              {...register('solutionName')}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="proposal-summary">Executive summary</label>
            <textarea
              id="proposal-summary"
              rows={3}
              data-testid="proposal-edit-summary"
              {...register('summary')}
            />
          </div>
          <fieldset className={styles.fieldset}>
            <legend className={styles.legend}>Key figures</legend>
            {highlights.fields.map(({ id }, i) => (
              <div key={id} className={styles.inlineFields}>
                <label className={styles.field}>
                  Label
                  <input
                    data-testid={`proposal-edit-highlight-${i}-label`}
                    {...register(`highlights.${i}.label`)}
                  />
                </label>
                <label className={styles.field}>
                  Value
                  <input
                    data-testid={`proposal-edit-highlight-${i}-value`}
                    {...register(`highlights.${i}.value`)}
                  />
                </label>
                <button
                  type="button"
                  className={styles.ghostButton}
                  data-testid={`proposal-edit-highlight-${i}-remove`}
                  onClick={() => highlights.remove(i)}
                >
                  Remove figure {i + 1}
                </button>
              </div>
            ))}
            {highlights.fields.length < PROPOSAL_SECTION_LIMITS.highlights && (
              <button
                type="button"
                className={styles.ghostButton}
                data-testid="proposal-edit-add-highlight"
                onClick={() => highlights.append({ label: '', value: '' })}
              >
                Add figure
              </button>
            )}
          </fieldset>
        </>
      )}
      {show('outcome') && (
        <div className={styles.field}>
          <label htmlFor="proposal-outcome">Outcome</label>
          <textarea
            id="proposal-outcome"
            rows={2}
            data-testid="proposal-edit-outcome"
            {...register('outcome')}
          />
        </div>
      )}
      {show('summary') && (
        <div className={styles.field}>
          <label htmlFor="proposal-recommendation">Recommendation</label>
          <select
            id="proposal-recommendation"
            data-testid="proposal-edit-recommendation"
            {...register('recommendation')}
          >
            {PROPOSAL_RECOMMENDATIONS.map((r) => (
              <option key={r} value={r}>
                {RECOMMENDATION_LABELS[r]}
              </option>
            ))}
          </select>
        </div>
      )}
      {show('decision') && (
        <>
          <div className={styles.field}>
            <label htmlFor="proposal-project-decision">
              Azure DevOps project
            </label>
            <select
              id="proposal-project-decision"
              data-testid="proposal-edit-project-decision"
              {...register('projectDecision')}
            >
              <option value="new-project">Create a new project</option>
              <option value="no-new-project">No new project</option>
            </select>
          </div>
          <div className={styles.field}>
            <label htmlFor="proposal-project-reason">
              Project decision reason
            </label>
            <input
              id="proposal-project-reason"
              data-testid="proposal-edit-project-reason"
              {...register('projectDecisionReason')}
            />
          </div>
        </>
      )}
      {show('options') && (
        <>
          <div className={styles.field}>
            <label htmlFor="proposal-rationale">Why this recommendation</label>
            <textarea
              id="proposal-rationale"
              rows={3}
              data-testid="proposal-edit-rationale"
              {...register('rationale')}
            />
          </div>
          <fieldset className={styles.fieldset}>
            <legend className={styles.legend}>Options considered</legend>
            {options.fields.map(({ id }, i) => (
              <div key={id} className={styles.phaseRow}>
                <label className={styles.field}>
                  Option {i + 1}
                  <input
                    data-testid={`proposal-edit-option-${i}-name`}
                    {...register(`options.${i}.name`)}
                  />
                </label>
                <label className={styles.field}>
                  Approach type
                  <input
                    maxLength={500}
                    data-testid={`proposal-edit-option-${i}-kind`}
                    {...register(`options.${i}.kind`)}
                  />
                </label>
                <label className={styles.field}>
                  Benefit
                  <textarea
                    data-testid={`proposal-edit-option-${i}-benefit`}
                    {...register(`options.${i}.benefit`)}
                  />
                </label>
                <label className={styles.field}>
                  Tradeoff
                  <textarea
                    data-testid={`proposal-edit-option-${i}-tradeoff`}
                    {...register(`options.${i}.tradeoff`)}
                  />
                </label>
                <details open={errors.options?.[i] ? true : undefined}>
                  <summary>Estimates for option {i + 1}</summary>
                  {estimateFields.map(([field, label, kind]) => (
                    <EstimateFields
                      key={field}
                      name={`options.${i}.${field}`}
                      label={label}
                      kind={kind}
                      control={control}
                      register={register}
                      onChangeEstimate={(value) =>
                        setValue(`options.${i}.${field}`, value, {
                          shouldDirty: true,
                        })
                      }
                    />
                  ))}
                </details>
                <button
                  type="button"
                  className={styles.ghostButton}
                  data-testid={`proposal-edit-option-${i}-remove`}
                  onClick={() => options.remove(i)}
                >
                  Remove option {i + 1}
                </button>
              </div>
            ))}
            {options.fields.length < PROPOSAL_SECTION_LIMITS.options && (
              <button
                type="button"
                className={styles.ghostButton}
                data-testid="proposal-edit-add-option"
                onClick={() =>
                  options.append(
                    optionToForm({ name: '', benefit: '', tradeoff: '' })
                  )
                }
              >
                Add option
              </button>
            )}
          </fieldset>
        </>
      )}
      {show('approach') && (
        <fieldset className={styles.fieldset}>
          <legend className={styles.legend}>How it will work</legend>
          {approach.fields.map(({ id }, i) => (
            <div key={id} className={styles.phaseRow}>
              <label className={styles.field}>
                Part {i + 1}
                <input
                  data-testid={`proposal-edit-approach-${i}-name`}
                  {...register(`approach.${i}.name`)}
                />
              </label>
              <label className={styles.field}>
                Description
                <textarea
                  data-testid={`proposal-edit-approach-${i}-description`}
                  {...register(`approach.${i}.description`)}
                />
              </label>
              <button
                type="button"
                className={styles.ghostButton}
                data-testid={`proposal-edit-approach-${i}-remove`}
                onClick={() => approach.remove(i)}
              >
                Remove part {i + 1}
              </button>
            </div>
          ))}
          {approach.fields.length < PROPOSAL_SECTION_LIMITS.approach && (
            <button
              type="button"
              className={styles.ghostButton}
              data-testid="proposal-edit-add-approach"
              onClick={() => approach.append({ name: '', description: '' })}
            >
              Add part
            </button>
          )}
        </fieldset>
      )}
      {show('scope') && (
        <>
          <div className={styles.field}>
            <label htmlFor="proposal-scope-included">
              Scope, one item per line
            </label>
            <textarea
              id="proposal-scope-included"
              rows={3}
              data-testid="proposal-edit-scope-included"
              {...register('scopeIncluded')}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="proposal-scope-excluded">
              Not included, one item per line
            </label>
            <textarea
              id="proposal-scope-excluded"
              rows={2}
              data-testid="proposal-edit-scope-excluded"
              {...register('scopeExcluded')}
            />
          </div>
        </>
      )}

      {draft?.content.delivery && !previewOnly && (
        <p>Ask Apex to update the plan and recalculate estimates together. Manual scope or phase changes clear the plan and its estimates. Use the canvas for rates.</p>
      )}
      {show('phases') && (
        <fieldset className={styles.fieldset}>
          <legend className={styles.legend}>Phases</legend>
          {phases.fields.map((field, index) => (
            <div
              key={field.id}
              className={styles.phaseRow}
              data-testid="proposal-edit-phase"
            >
              <div className={styles.field}>
                <label htmlFor={`proposal-phase-${index}-name`}>
                  Phase {index + 1} name
                </label>
                <input
                  id={`proposal-phase-${index}-name`}
                  data-testid={`proposal-edit-phase-${index}-name`}
                  {...register(`phases.${index}.name`)}
                />
              </div>
              <div className={styles.field}>
                <label htmlFor={`proposal-phase-${index}-deliverables`}>
                  Deliverables, one per line
                </label>
                <textarea
                  id={`proposal-phase-${index}-deliverables`}
                  rows={2}
                  data-testid={`proposal-edit-phase-${index}-deliverables`}
                  {...register(`phases.${index}.deliverables`)}
                />
              </div>
              <button
                type="button"
                className={styles.ghostButton}
                data-testid={`proposal-edit-phase-${index}-remove`}
                onClick={() => phases.remove(index)}
              >
                Remove phase {index + 1}
              </button>
            </div>
          ))}
          <button
            type="button"
            className={styles.ghostButton}
            data-testid="proposal-edit-add-phase"
            onClick={() => phases.append({ name: '', deliverables: '' })}
          >
            Add phase
          </button>
        </fieldset>
      )}

      {show('estimates') && !draft?.content.delivery &&
        estimateFields.map(([name, label, kind]) => (
          <EstimateFields
            key={name}
            name={name}
            label={label}
            kind={kind}
            control={control}
            register={register}
          />
        ))}

      {show('risks') && (
        <>
          <div className={styles.field}>
            <label htmlFor="proposal-dependencies">
              Dependencies, one per line
            </label>
            <textarea
              id="proposal-dependencies"
              rows={2}
              data-testid="proposal-edit-dependencies"
              {...register('dependencies')}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="proposal-risks">Risks, one per line</label>
            <textarea
              id="proposal-risks"
              rows={2}
              data-testid="proposal-edit-risks"
              {...register('risks')}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="proposal-assumptions">
              Assumptions, one per line
            </label>
            <textarea
              id="proposal-assumptions"
              rows={2}
              data-testid="proposal-edit-assumptions"
              {...register('assumptions')}
            />
          </div>
        </>
      )}
      {show('decision') && (
        <>
          <div className={styles.field}>
            <label htmlFor="proposal-action-owner">Action owner</label>
            <input
              id="proposal-action-owner"
              maxLength={500}
              data-testid="proposal-edit-action-owner"
              {...register('actionOwner')}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="proposal-next-step">Next step</label>
            <input
              id="proposal-next-step"
              data-testid="proposal-edit-next-step"
              {...register('nextStep')}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="proposal-success-criteria">Success criteria</label>
            <textarea
              id="proposal-success-criteria"
              maxLength={500}
              rows={2}
              data-testid="proposal-edit-success-criteria"
              {...register('successCriteria')}
            />
          </div>
        </>
      )}

      {(fieldErrors || problems.length > 0) && (
        <div
          role="alert"
          className={styles.error}
          data-testid="proposal-edit-errors"
        >
          <p>Fix these before saving:</p>
          <ul className={styles.bulletList}>
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
            {fieldErrors && (
              <li>
                Some fields have values that are not valid. Check the numbers
                and currency codes.
              </li>
            )}
          </ul>
        </div>
      )}

      <div className={styles.actions}>
        <button
          type="button"
          className={styles.ghostButton}
          onClick={onCancel}
          disabled={pending}
          data-testid="proposal-edit-cancel"
        >
          Cancel
        </button>
        <button
          type="submit"
          className={styles.primaryButton}
          disabled={pending}
          data-testid="proposal-save"
        >
          {previewOnly ? 'Update preview' : 'Save draft'}
        </button>
      </div>
    </form>
  );
};
