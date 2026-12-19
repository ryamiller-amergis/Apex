/**
 * Request a Product (V1) — questionnaire validation (INT-02).
 * Shared by the client form and the server route. The server result is authoritative.
 */
import {
  PRODUCT_REQUEST_AI_PREFERENCES,
  PRODUCT_REQUEST_AUDIENCES,
  PRODUCT_REQUEST_DATA_SENSITIVITIES,
  PRODUCT_REQUEST_TYPES,
  type ProductRequestQuestionnaire,
} from '../types/productRequest';

export const REQUIRED_TEXT_LIMITS = {
  title: 200,
  requesterName: 200,
  department: 200,
  request: 5000,
  problem: 5000,
  existingSolution: 1000,
} as const;

export const OPTIONAL_TEXT_LIMITS = {
  advantage: 2000,
  constraints: 2000,
  budget: 500,
  existingSystemStack: 500,
} as const;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export type QuestionnaireValidation =
  | { ok: true; value: ProductRequestQuestionnaire }
  | { ok: false; errors: Record<string, string> };

function isRealIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Reads a text field. Returns null for a non-text value, so the caller can report it. */
function readText(raw: Record<string, unknown>, key: string): string | null | undefined {
  const value = raw[key];
  if (value === undefined || value === null) return undefined;
  return typeof value === 'string' ? value.trim() : null;
}

export function validateQuestionnaire(input: unknown): QuestionnaireValidation {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, errors: { form: 'invalid-shape' } };
  }
  const raw = input as Record<string, unknown>;
  const errors: Record<string, string> = {};
  const values: Record<string, string> = {};

  for (const [key, max] of Object.entries(REQUIRED_TEXT_LIMITS)) {
    const text = readText(raw, key);
    if (text === null) errors[key] = 'invalid-value';
    else if (!text) errors[key] = 'required';
    else if (text.length > max) errors[key] = 'too-long';
    else values[key] = text;
  }

  for (const [key, max] of Object.entries(OPTIONAL_TEXT_LIMITS)) {
    const text = readText(raw, key);
    if (text === null) errors[key] = 'invalid-value';
    else if (text && text.length > max) errors[key] = 'too-long';
    else if (text) values[key] = text;
  }

  const audience = readText(raw, 'audience');
  if (!audience) errors.audience = 'required';
  else if (!(PRODUCT_REQUEST_AUDIENCES as readonly string[]).includes(audience)) errors.audience = 'invalid-value';
  else values.audience = audience;

  const dataSensitivity = readText(raw, 'dataSensitivity');
  if (!dataSensitivity) errors.dataSensitivity = 'required';
  else if (!(PRODUCT_REQUEST_DATA_SENSITIVITIES as readonly string[]).includes(dataSensitivity)) {
    errors.dataSensitivity = 'invalid-value';
  } else values.dataSensitivity = dataSensitivity;

  const aiPreference = readText(raw, 'aiPreference');
  if (aiPreference === null || (aiPreference && !PRODUCT_REQUEST_AI_PREFERENCES.some((value) => value === aiPreference))) {
    errors.aiPreference = 'invalid-value';
  } else if (aiPreference) {
    values.aiPreference = aiPreference;
  }

  const requestType = readText(raw, 'requestType');
  if (requestType) {
    if ((PRODUCT_REQUEST_TYPES as readonly string[]).includes(requestType)) values.requestType = requestType;
    else errors.requestType = 'invalid-value';
  } else if (requestType === null) {
    errors.requestType = 'invalid-value';
  }

  const targetDate = readText(raw, 'targetDate');
  if (targetDate === null) errors.targetDate = 'invalid-value';
  else if (targetDate && !isRealIsoDate(targetDate)) errors.targetDate = 'invalid-value';
  else if (targetDate) values.targetDate = targetDate;

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: values as unknown as ProductRequestQuestionnaire };
}
