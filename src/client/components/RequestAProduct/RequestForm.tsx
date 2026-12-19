import React, { useRef, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  PRODUCT_REQUEST_AI_PREFERENCES,
  PRODUCT_REQUEST_AI_PREFERENCE_LABELS,
  PRODUCT_REQUEST_AUDIENCES,
  PRODUCT_REQUEST_DATA_SENSITIVITIES,
  PRODUCT_REQUEST_TYPES,
} from '../../../shared/types/productRequest';
import {
  OPTIONAL_TEXT_LIMITS,
  REQUIRED_TEXT_LIMITS,
} from '../../../shared/utils/productRequestValidation';
import {
  ProductRequestApiError,
  useProductRequestDetail,
  useSaveProductRequestDraft,
  useSubmitProductRequest,
  type ProductRequestDetail,
} from '../../hooks/useProductRequests';
import { useSpeechInput } from '../../hooks/useSpeechInput';
import { RequestFilesField } from './RequestFilesField';
import { AUDIENCE_LABELS, DATA_SENSITIVITY_LABELS, REQUEST_TYPE_LABELS, submittedReviewText } from './labels';
import styles from './RequestAProduct.module.css';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const requiredText = (label: string, max: number) =>
  z
    .string()
    .trim()
    .min(1, `${label} is required`)
    .max(max, `${label} must be ${max} characters or fewer`);

const optionalText = (label: string, max: number) =>
  z.string().trim().max(max, `${label} must be ${max} characters or fewer`);

const formSchema = z.object({
  title: requiredText('Title', REQUIRED_TEXT_LIMITS.title),
  requesterName: requiredText('Your name', REQUIRED_TEXT_LIMITS.requesterName),
  department: requiredText('Department', REQUIRED_TEXT_LIMITS.department),
  request: requiredText('What you want to build', REQUIRED_TEXT_LIMITS.request),
  problem: requiredText('The problem', REQUIRED_TEXT_LIMITS.problem),
  existingSolution: requiredText('What you use today', REQUIRED_TEXT_LIMITS.existingSolution),
  audience: z.enum(PRODUCT_REQUEST_AUDIENCES, { error: 'Choose who will use it' }),
  dataSensitivity: z.enum(PRODUCT_REQUEST_DATA_SENSITIVITIES, { error: 'Choose the data sensitivity' }),
  aiPreference: z.enum(['', ...PRODUCT_REQUEST_AI_PREFERENCES] as const),
  requestType: z.enum(['', ...PRODUCT_REQUEST_TYPES] as const),
  advantage: optionalText('Advantage', OPTIONAL_TEXT_LIMITS.advantage),
  constraints: optionalText('Constraints', OPTIONAL_TEXT_LIMITS.constraints),
  budget: optionalText('Budget', OPTIONAL_TEXT_LIMITS.budget),
  existingSystemStack: optionalText('Existing stack', OPTIONAL_TEXT_LIMITS.existingSystemStack),
  targetDate: z
    .string()
    .refine((value) => value === '' || DATE_PATTERN.test(value), 'Enter a valid date'),
});

type FormValues = z.infer<typeof formSchema>;
type NarrativeKey = 'request' | 'problem' | 'existingSolution' | 'advantage' | 'constraints';
const FIELD_NAMES = Object.keys(formSchema.shape) as Array<keyof FormValues>;

const FIELD_ERROR_TEXT: Record<string, string> = {
  required: 'This field is required.',
  'too-long': 'This answer is too long.',
  'invalid-value': 'Choose a valid value.',
};

function toFormValues(answers: Record<string, unknown>): FormValues {
  const values: Record<string, string> = {};
  for (const name of FIELD_NAMES) {
    const value = answers[name];
    values[name] = typeof value === 'string' ? value : '';
  }
  return values as FormValues;
}

function makeSubmissionKey(): string {
  const random = globalThis.crypto?.randomUUID?.();
  return random ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export interface RequestFormProps {
  requestId: string;
  onBack: () => void;
  'data-testid'?: string;
}

export const RequestForm: React.FC<RequestFormProps> = ({ requestId, onBack, 'data-testid': testId }) => {
  const detail = useProductRequestDetail(requestId);
  if (detail.isPending) return <p role="status" className={styles.hint}>Loading request…</p>;
  if (detail.isError || !detail.data) {
    return (
      <div>
        <p role="alert" className={styles.error}>This request could not be opened.</p>
        <button type="button" className={styles.ghostButton} onClick={onBack} data-testid="request-form-error-back-btn">Back to my requests</button>
      </div>
    );
  }
  if (detail.data.status !== 'draft') {
    return <RequestSummary detail={detail.data} onBack={onBack} />;
  }
  return <RequestFormBody detail={detail.data} onBack={onBack} testId={testId} />;
};

const RequestSummary: React.FC<{ detail: ProductRequestDetail; onBack: () => void }> = ({ detail, onBack }) => (
  <section aria-labelledby="product-request-summary-heading" className={styles.panel}>
    <h2 id="product-request-summary-heading" className={styles.heading}>Request status</h2>
    <p data-testid="product-request-status">
      Status: <strong>{detail.status.replace(/_/g, ' ')}</strong>
    </p>
    {detail.status === 'submitted' && (
      <p className={styles.notice}>{submittedReviewText(detail.answers.dataSensitivity === 'regulated', detail.attachments.length > 0)}</p>
    )}
    <button type="button" className={styles.ghostButton} onClick={onBack} data-testid="request-summary-back-btn">Back to my requests</button>
  </section>
);

const RequestFormBody: React.FC<{ detail: ProductRequestDetail; onBack: () => void; testId?: string }> = ({ detail, onBack, testId }) => {
  const [submissionKey] = useState(makeSubmissionKey);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: toFormValues(detail.answers),
  });
  const save = useSaveProductRequestDraft(detail.id);
  const submit = useSubmitProductRequest(detail.id);
  const [speechField, setSpeechField] = useState<NarrativeKey | null>(null);
  const speechTarget = useRef<NarrativeKey | null>(null);
  const speech = useSpeechInput((text) => {
    const target = speechTarget.current;
    const sensitivity = form.getValues('dataSensitivity');
    if (target && sensitivity && sensitivity !== 'regulated') {
      form.setValue(target, text, { shouldDirty: true, shouldValidate: true });
    }
  });
  const dataSensitivity = useWatch({ control: form.control, name: 'dataSensitivity' });
  const speechBusy = speech.isStarting || speech.isListening;
  const speechAvailable = speech.isSpeechSupported && Boolean(dataSensitivity) && dataSensitivity !== 'regulated';
  const speechHelp = !speech.isSpeechSupported
    ? 'Your browser does not support dictation. You can still type your answers.'
    : dataSensitivity === 'regulated'
      ? 'Dictation is unavailable for regulated requests. Type your answers.'
      : !dataSensitivity
        ? 'Choose the data sensitivity to use dictation. Your browser may send audio to its speech service.'
        : 'Use the microphone to dictate an answer. Your browser may send audio to its speech service.';

  const saveDraft = async () => {
    if (speechBusy) return;
    setFormError(null);
    setSavedNotice(null);
    try {
      await save.mutateAsync(form.getValues());
      setSavedNotice('Draft saved.');
    } catch {
      // The save error shows through save.isError below. Answers stay in the form.
    }
  };

  const onSubmit = async (values: FormValues) => {
    if (speechBusy) return;
    setFormError(null);
    try {
      await save.mutateAsync(values);
      await submit.mutateAsync({ submissionIntentKey: submissionKey });
    } catch (error) {
      if (error instanceof ProductRequestApiError && error.status === 422 && error.body.errors) {
        for (const [field, code] of Object.entries(error.body.errors)) {
          const text = FIELD_ERROR_TEXT[code] ?? 'Check this answer.';
          if ((FIELD_NAMES as string[]).includes(field)) {
            form.setError(field as keyof FormValues, { type: 'server', message: text });
          } else {
            setFormError(`${field}: ${text}`);
          }
        }
        return;
      }
      setFormError(error instanceof Error ? error.message : 'The request could not be submitted.');
    }
  };

  const errors = form.formState.errors;
  const isBusy = save.isPending || submit.isPending;
  const dictationFor = (name: NarrativeKey): DictationControl => ({
    active: speechBusy && speechField === name,
    disabled: isBusy || !speechAvailable || (speechBusy && speechField !== name),
    error: speechField === name ? speech.speechError : null,
    onToggle: () => {
      if (!speechAvailable || (speechBusy && speechField !== name)) return;
      speechTarget.current = name;
      setSpeechField(name);
      speech.toggle(form.getValues(name));
    },
  });

  return (
    <section aria-labelledby="product-request-form-heading" className={styles.panel}>
      <h2 id="product-request-form-heading" className={styles.heading}>Request a product</h2>
      <p className={styles.hint}>Answer each question. Your answers stay here until you submit.</p>

      <form className={styles.form} onSubmit={form.handleSubmit(onSubmit)} noValidate data-testid={testId ?? 'product-request-form'}>
        <TextField label="Title" name="title" form={form} error={errors.title?.message} data-testid="product-request-title-input" />
        <TextField label="Your name" name="requesterName" form={form} error={errors.requesterName?.message} data-testid="product-request-requester-name-input" />
        <TextField label="Department" name="department" form={form} error={errors.department?.message} data-testid="product-request-department-input" />
        <SelectField
          label="Data sensitivity"
          name="dataSensitivity"
          form={form}
          error={errors.dataSensitivity?.message}
          disabled={speechBusy}
          data-testid="product-request-data-sensitivity-select"
          options={[
            { value: '', label: 'Choose…' },
            ...PRODUCT_REQUEST_DATA_SENSITIVITIES.map((value) => ({ value, label: DATA_SENSITIVITY_LABELS[value] })),
          ]}
        />
        <p id="product-request-dictation-help" className={styles.hint}>{speechHelp}</p>
        <TextArea label="What do you want to build?" name="request" form={form} error={errors.request?.message} dictation={dictationFor('request')} data-testid="product-request-request-textarea" />
        <TextArea label="What problem does it solve?" name="problem" form={form} error={errors.problem?.message} dictation={dictationFor('problem')} data-testid="product-request-problem-textarea" />
        <TextArea label="What do you use today?" name="existingSolution" form={form} error={errors.existingSolution?.message} dictation={dictationFor('existingSolution')} data-testid="product-request-existing-solution-textarea" />

        <SelectField
          label="Who will use it?"
          name="audience"
          form={form}
          error={errors.audience?.message}
          data-testid="product-request-audience-select"
          options={[
            { value: '', label: 'Choose…' },
            ...PRODUCT_REQUEST_AUDIENCES.map((value) => ({ value, label: AUDIENCE_LABELS[value] })),
          ]}
        />
        <SelectField
          label="Should the product include AI features? (optional)"
          name="aiPreference"
          form={form}
          error={errors.aiPreference?.message}
          data-testid="product-request-ai-preference-select"
          options={[
            { value: '', label: 'Not answered' },
            ...PRODUCT_REQUEST_AI_PREFERENCES.map((value) => ({ value, label: PRODUCT_REQUEST_AI_PREFERENCE_LABELS[value] })),
          ]}
        />
        <SelectField
          label="Type of request (optional)"
          name="requestType"
          form={form}
          error={errors.requestType?.message}
          data-testid="product-request-type-select"
          options={[
            { value: '', label: 'Not sure' },
            ...PRODUCT_REQUEST_TYPES.map((value) => ({ value, label: REQUEST_TYPE_LABELS[value] })),
          ]}
        />

        <TextArea label="Advantage (optional)" name="advantage" form={form} error={errors.advantage?.message} dictation={dictationFor('advantage')} data-testid="product-request-advantage-textarea" />
        <TextArea label="Constraints (optional)" name="constraints" form={form} error={errors.constraints?.message} dictation={dictationFor('constraints')} data-testid="product-request-constraints-textarea" />
        <TextField label="Budget (optional)" name="budget" form={form} error={errors.budget?.message} data-testid="product-request-budget-input" />
        <TextField label="Existing stack (optional)" name="existingSystemStack" form={form} error={errors.existingSystemStack?.message} data-testid="product-request-existing-stack-input" />
        <TextField label="Target date (optional)" name="targetDate" type="date" form={form} error={errors.targetDate?.message} data-testid="product-request-target-date-input" />

        <RequestFilesField requestId={detail.id} attachments={detail.attachments} regulated={dataSensitivity === 'regulated'} data-testid="request-files-field" />

        {formError && <p role="alert" className={styles.error}>{formError}</p>}
        {save.isError && !formError && <p role="alert" className={styles.error}>The draft could not be saved.</p>}
        {savedNotice && <p role="status" className={styles.hint}>{savedNotice}</p>}

        <div className={styles.actions}>
          <button type="button" className={styles.ghostButton} onClick={onBack} data-testid="request-form-back-btn">Back to my requests</button>
          <button type="button" className={styles.ghostButton} onClick={() => void saveDraft()} disabled={isBusy || speechBusy} data-testid="request-form-save-draft-btn">
            Save draft
          </button>
          <button type="submit" className={styles.primaryButton} disabled={isBusy || speechBusy} data-testid="request-form-submit-btn">
            {submit.isPending ? 'Submitting…' : 'Submit request'}
          </button>
        </div>
      </form>
    </section>
  );
};

interface FieldProps {
  label: string;
  name: keyof FormValues;
  form: ReturnType<typeof useForm<FormValues>>;
  error?: string;
  'data-testid'?: string;
}

const fieldId = (name: string) => `product-request-${name}`;

const TextField: React.FC<FieldProps & { type?: string }> = ({ label, name, form, error, type = 'text', 'data-testid': testId }) => (
  <div className={styles.field}>
    <label htmlFor={fieldId(name)}>{label}</label>
    <input id={fieldId(name)} type={type} aria-invalid={Boolean(error)} data-testid={testId ?? `${fieldId(name)}-input`} {...form.register(name)} />
    {error && <p className={styles.error}>{error}</p>}
  </div>
);

interface DictationControl {
  active: boolean;
  disabled: boolean;
  error: string | null;
  onToggle: () => void;
}

const TextArea: React.FC<FieldProps & { dictation: DictationControl }> = ({ label, name, form, error, dictation, 'data-testid': testId }) => (
  <div className={styles.field}>
    <div className={styles.dictationLabel}>
      <label htmlFor={fieldId(name)}>{label}</label>
      <button
        type="button"
        className={`${styles.ghostButton} ${styles.dictationButton}`}
        aria-label={`${dictation.active ? 'Stop dictation' : 'Dictate'}: ${label}`}
        aria-describedby="product-request-dictation-help"
        aria-controls={fieldId(name)}
        disabled={dictation.disabled}
        onClick={dictation.onToggle}
        data-testid={`${fieldId(name)}-microphone`}
      >
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="7" y="2.5" width="6" height="10" rx="3" />
          <path d="M4.5 9.5v0.5a5.5 5.5 0 0 0 11 0v-0.5M10 15.5v2.5M7.5 18h5" />
        </svg>
        {dictation.active ? 'Stop' : 'Dictate'}
      </button>
    </div>
    <textarea id={fieldId(name)} rows={3} readOnly={dictation.active} aria-invalid={Boolean(error)} data-testid={testId ?? `${fieldId(name)}-textarea`} {...form.register(name)} />
    {dictation.active && <p role="status" className={styles.hint}>Dictation is on. Select Stop when you finish.</p>}
    {dictation.error && <p role="alert" className={styles.error}>{dictation.error}</p>}
    {error && <p className={styles.error}>{error}</p>}
  </div>
);

const SelectField: React.FC<FieldProps & { disabled?: boolean; options: Array<{ value: string; label: string }> }> = ({
  label,
  name,
  form,
  error,
  disabled,
  options,
  'data-testid': testId,
}) => (
  <div className={styles.field}>
    <label htmlFor={fieldId(name)}>{label}</label>
    <select id={fieldId(name)} aria-invalid={Boolean(error)} disabled={disabled} data-testid={testId ?? `${fieldId(name)}-select`} {...form.register(name)}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
    {error && <p className={styles.error}>{error}</p>}
  </div>
);
