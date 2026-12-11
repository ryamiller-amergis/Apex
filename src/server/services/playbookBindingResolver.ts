/**
 * Substitutes documented Playbook binding placeholders.
 *
 * Placeholders are data, not expressions. Only `input.<field>`,
 * `steps.<stepId>.<field>`, and `steps.<joinId>.arms.<stepId>.<field>` are accepted.
 * A string that is exactly one placeholder is replaced with the bound value's original type;
 * mixed strings stringify.
 */

export class PlaybookBindingError extends Error {
  constructor(placeholder: string, detail?: string) {
    super(
      detail ??
        `Playbook binding "${placeholder}" is not one of input.<field>, steps.<stepId>.<field>, or steps.<joinId>.arms.<stepId>.<field>.`
    );
    this.name = 'PlaybookBindingError';
  }
}

export interface PlaybookBindingContext {
  input: Record<string, unknown>;
  steps: Record<string, Record<string, unknown>>;
}

export interface PlaybookStepBindingReference {
  placeholder: string;
  stepId: string;
  field: string;
  /** Set when the path reads one arm of a join. `stepId` is the join. */
  armStepId?: string;
}

const DOCUMENTED_PLACEHOLDER = /\$\{(?:input\.[A-Za-z][A-Za-z0-9_]*|steps\.[A-Za-z][A-Za-z0-9_-]*\.arms\.[A-Za-z][A-Za-z0-9_-]*\.[A-Za-z][A-Za-z0-9_]*|steps\.[A-Za-z][A-Za-z0-9_-]*\.[A-Za-z][A-Za-z0-9_]*)\}/;
const EMBEDDED_PLACEHOLDER = /\$\{([^}]+)\}/g;
const ARM_PLACEHOLDER = /\$\{steps\.([A-Za-z][A-Za-z0-9_-]*)\.arms\.([A-Za-z][A-Za-z0-9_-]*)\.([A-Za-z][A-Za-z0-9_]*)\}/g;
const STEP_PLACEHOLDER = /\$\{steps\.([A-Za-z][A-Za-z0-9_-]*)\.([A-Za-z][A-Za-z0-9_]*)\}/g;
const INPUT_PATH = /^[A-Za-z][A-Za-z0-9_]*$/;
const STEP_PATH = /^[A-Za-z][A-Za-z0-9_-]*\.[A-Za-z][A-Za-z0-9_]*$/;
const ARM_PATH = /^([A-Za-z][A-Za-z0-9_-]*)\.arms\.([A-Za-z][A-Za-z0-9_-]*)\.([A-Za-z][A-Za-z0-9_]*)$/;

export function configHasBindings(config: unknown): boolean {
  return DOCUMENTED_PLACEHOLDER.test(JSON.stringify(config));
}

/** Returns every explicit cross-step binding in a config without evaluating it. */
export function collectStepBindingReferences(config: unknown): PlaybookStepBindingReference[] {
  const references: PlaybookStepBindingReference[] = [];

  function visit(value: unknown): void {
    if (typeof value === 'string') {
      const armMatches = [...value.matchAll(ARM_PLACEHOLDER)];
      for (const match of armMatches) {
        references.push({
          placeholder: match[0],
          stepId: match[1],
          armStepId: match[2],
          field: match[3],
        });
      }
      if (armMatches.length > 0) return;
      for (const match of value.matchAll(STEP_PLACEHOLDER)) {
        references.push({
          placeholder: match[0],
          stepId: match[1],
          field: match[2],
        });
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (value && typeof value === 'object') {
      Object.values(value as Record<string, unknown>).forEach(visit);
    }
  }

  visit(config);
  return references;
}

export function resolvePlaybookBindings<T>(value: T, context: PlaybookBindingContext): T {
  return resolveUnknown(value, context) as T;
}

function resolveUnknown(value: unknown, context: PlaybookBindingContext): unknown {
  if (typeof value === 'string') return resolveString(value, context);
  if (Array.isArray(value)) return value.map((entry) => resolveUnknown(entry, context));
  if (value && typeof value === 'object') {
    const resolved: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      resolved[key] = resolveUnknown(entry, context);
    }
    return resolved;
  }
  return value;
}

function formatEmbeddedBinding(bound: unknown): string {
  if (bound == null) return '';
  return typeof bound === 'object' ? JSON.stringify(bound) : String(bound);
}

function resolveString(value: string, context: PlaybookBindingContext): unknown {
  const trimmed = value.trim();
  const full = trimmed.match(/^\$\{([^}]+)\}$/);
  if (full && full[0] === trimmed) {
    const [namespace, ...rest] = full[1].split('.');
    return lookup(namespace, rest.join('.'), full[0], context);
  }

  return value.replace(EMBEDDED_PLACEHOLDER, (match, body: string) => {
    const [namespace, ...rest] = body.split('.');
    const path = rest.join('.');
    if (namespace === 'input' && INPUT_PATH.test(path)) {
      return formatEmbeddedBinding(context.input[path]);
    }
    if (namespace === 'steps' && ARM_PATH.test(path)) {
      return formatEmbeddedBinding(lookupArm(path, context));
    }
    if (namespace === 'steps' && STEP_PATH.test(path)) {
      const [stepId, field] = path.split('.');
      return formatEmbeddedBinding(context.steps[stepId]?.[field]);
    }
    // Leftover `${` in agent text is not a Playbook binding.
    return match;
  });
}

function lookup(
  namespace: string,
  path: string,
  placeholder: string,
  context: PlaybookBindingContext,
): unknown {
  if (namespace === 'input') {
    if (!INPUT_PATH.test(path)) throw new PlaybookBindingError(placeholder);
    return context.input[path];
  }

  if (namespace !== 'steps') throw new PlaybookBindingError(placeholder);
  if (ARM_PATH.test(path)) return lookupArm(path, context);
  if (!STEP_PATH.test(path)) throw new PlaybookBindingError(placeholder);
  const [stepId, field] = path.split('.');
  const output = context.steps[stepId];
  const bound = output?.[field];
  if (bound == null) {
    throw new PlaybookBindingError(
      placeholder,
      output
        ? `Playbook binding "${placeholder}" is empty because step ${stepId} did not produce ${field}.`
        : `Playbook binding "${placeholder}" is empty because step ${stepId} has no output.`,
    );
  }
  return bound;
}

function lookupArm(path: string, context: PlaybookBindingContext): unknown {
  const match = ARM_PATH.exec(path);
  if (!match) return undefined;
  const arms = context.steps[match[1]]?.arms;
  if (!arms || typeof arms !== 'object' || Array.isArray(arms)) return undefined;
  const arm = (arms as Record<string, unknown>)[match[2]];
  if (!arm || typeof arm !== 'object' || Array.isArray(arm)) return undefined;
  return (arm as Record<string, unknown>)[match[3]];
}
