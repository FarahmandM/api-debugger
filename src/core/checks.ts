import { LogData, REDACTED, SavedRequest } from './types.js';
import { formatBody, isRawJson, parseJson } from './body.js';
import { interpolate, Variables } from './environment.js';
import { isSensitiveField, isSensitiveHeader, redactBody, redactHeaders, redactSecretsInText, redactValues } from './redactor.js';

/**
 * Checks and saved values are plain text, never code: a collection from
 * someone else can't run anything on your machine.
 */

export interface CheckResult {
  /** The check as written, with sensitive expected values masked. */
  check: string;
  ok: boolean;
  /** Why it failed. */
  message?: string;
}

const OPERATORS = ['==', '!=', '<=', '>=', '<', '>', 'not contains', 'contains', 'not exists', 'exists'] as const;
type Operator = (typeof OPERATORS)[number];

interface Check {
  target: string;
  op: Operator;
  expected: string;
}

type Target = { kind: 'status' | 'duration' | 'body' } | { kind: 'header'; name: string } | { kind: 'json'; path: string[] };

function parseTarget(text: string): Target {
  if (text === 'status' || text === 'duration' || text === 'body') return { kind: text };
  const header = /^header\.([^\s:]+)$/i.exec(text);
  if (header) return { kind: 'header', name: header[1].toLowerCase() };
  if (/^json(?:[.[]|$)/.test(text)) {
    const path: string[] = [];
    const step = /\.([^.[\]\s]+)|\[(\d+)\]|\["([^"]+)"\]/y;
    step.lastIndex = 4;
    while (step.lastIndex < text.length) {
      const m = step.exec(text);
      if (!m) throw new Error(`Can't read "${text}". Write it like json.items[0].id`);
      path.push(m[1] ?? m[2] ?? m[3]);
    }
    return { kind: 'json', path };
  }
  throw new Error(`Unknown value "${text}". Use status, duration, body, header.<name> or json.<path>`);
}

/** Parses e.g. `status == 200`, `json.items[0].id exists` or `header.content-type contains json`. */
export function parseCheck(line: string): Check {
  const m = /^(json(?:\["[^"]+"\]|(?!\[")[^\s=!<>])*|(?!json)[^\s=!<>]+)\s*(==|!=|<=|>=|<|>|not\s+contains\b|contains\b|not\s+exists\b|exists\b)\s*([\s\S]*)$/.exec(line.trim());
  if (!m) throw new Error(`Invalid check "${line.trim()}". Examples: status == 200, json.id exists, duration < 500`);
  const op = m[2].replace(/\s+/g, ' ') as Operator;
  parseTarget(m[1]);
  if (op.endsWith('exists') ? m[3] : !m[3]) {
    throw new Error(`Invalid check "${line.trim()}": "${op}" ${m[3] ? 'takes no value' : 'needs a value'}`);
  }
  return { target: m[1], op, expected: m[3] };
}

/** Parses `name = json.path`, the way a response value is saved as a variable. */
export function parseSave(line: string): [name: string, source: string] {
  const m = /^([\w.-]+)\s*=\s*(\S[\s\S]*)$/.exec(line.trim());
  if (!m) throw new Error(`Invalid line "${line.trim()}". Expected e.g. "token = json.access_token".`);
  parseTarget(m[2]);
  return [m[1], m[2]];
}

/** The value a target points at, or undefined. Only the data's own properties are read. */
function read(target: Target, log: LogData): unknown {
  switch (target.kind) {
    case 'status':
      return log.response.status;
    case 'duration':
      return log.duration;
    case 'body':
      return formatBody(log.response.body);
    case 'header': {
      const found = Object.entries(log.response.headers).find(([k]) => k.toLowerCase() === target.name);
      return found?.[1];
    }
    case 'json': {
      let value: unknown = log.response.body;
      for (const key of target.path) {
        if (value === null || value === undefined || !Object.prototype.hasOwnProperty.call(value, key)) return undefined;
        value = (value as Record<string, unknown>)[key];
      }
      return value;
    }
  }
}

const json = (value: unknown) => (value === undefined ? 'nothing' : JSON.stringify(value));

function isSensitiveTarget(target: Target): boolean {
  if (target.kind === 'header') return isSensitiveHeader(target.name);
  return target.kind === 'json' && target.path.some((key) => isSensitiveField(key));
}

/** A check as text that can be shown: `json.token == abc` hides `abc`. */
export function describeCheck(line: string): string {
  try {
    const { target, op, expected } = parseCheck(line);
    if (expected && isSensitiveTarget(parseTarget(target)) && !/^\{\{[^{}]+\}\}$/.test(expected)) return `${target} ${op} ${REDACTED}`;
  } catch {
    /* shown as it is */
  }
  return redactSecretsInText(line.trim());
}

function compare(op: Operator, actual: unknown, expected: string, isText: boolean): boolean {
  if (op === 'exists') return actual !== undefined;
  if (op === 'not exists') return actual === undefined;

  let value: unknown = expected;
  try {
    value = parseJson(expected);
  } catch {
    /* plain text */
  }
  const text = typeof value === 'string' ? value : expected;
  const contains = () => {
    if (Array.isArray(actual)) return actual.some((item) => JSON.stringify(item) === JSON.stringify(value));
    return typeof actual === 'string' ? actual.includes(text) : actual !== undefined && JSON.stringify(actual).includes(text);
  };
  const equals = () => {
    // Headers and text bodies have no types: "5" and 5 are the same there.
    if (isText) return actual === text || actual === expected;
    return actual !== undefined && canonical(actual) === canonical(value);
  };
  switch (op) {
    case '==':
      return equals();
    case '!=':
      return !equals();
    case 'contains':
      return contains();
    case 'not contains':
      return !contains();
    default: {
      if (actual === undefined || actual === null || actual === '') return false;
      const a = Number(isRawJson(actual) ? JSON.stringify(actual) : actual);
      const b = Number(text);
      if (Number.isNaN(a) || Number.isNaN(b)) return false;
      return op === '<' ? a < b : op === '<=' ? a <= b : op === '>' ? a > b : a >= b;
    }
  }
}

/** JSON with sorted keys, so objects are equal whatever the order of their keys. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v) && !isRawJson(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v
  );
}

/** What a check found, masked first and then cut, so no part of a secret is left. */
function describeActual(target: Target, actual: unknown, secrets: readonly string[]): string {
  if (actual === undefined) return 'nothing';
  if (isSensitiveTarget(target)) return REDACTED;
  const masked = target.kind === 'header' ? redactHeaders({ [target.name]: String(actual) })[target.name] : redactBody(actual);
  const text = json(redactValues(masked, secrets));
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

/**
 * Runs checks against a response. `{{name}}` in the expected value is filled
 * in; environment variables are not. `secrets` are values to mask in the
 * messages, besides the ones that look secret.
 */
export function runChecks(checks: string[], log: LogData, vars: Variables = {}, secrets: readonly string[] = []): CheckResult[] {
  return checks.map((line) => {
    const check = describeCheck(line);
    try {
      const { target: name, op, expected } = parseCheck(line);
      const target = parseTarget(name);
      const actual = read(target, log);
      if (compare(op, actual, interpolate(expected, vars, {}), target.kind === 'header' || target.kind === 'body')) return { check, ok: true };
      return { check, ok: false, message: `got ${describeActual(target, actual, secrets)}` };
    } catch (err) {
      return { check, ok: false, message: (err as Error).message };
    }
  });
}

export interface SavedValues {
  values: Variables;
  /** The values that look secret by name, to be masked wherever they show up. */
  secrets: string[];
  /** What wasn't in the response. */
  missing: string[];
}

/** Reads the values a request saves as variables from its response. */
export function readSaved(save: Record<string, string>, log: LogData): SavedValues {
  const out: SavedValues = { values: {}, secrets: [], missing: [] };
  const values: [string, string][] = [];
  for (const [name, source] of Object.entries(save)) {
    let value: unknown;
    let sensitive = isSensitiveField(name);
    try {
      const target = parseTarget(source);
      value = read(target, log);
      sensitive ||= isSensitiveTarget(target);
    } catch {
      /* reported as missing */
    }
    if (value === undefined || value === null) {
      out.missing.push(`${name} (${source})`);
      continue;
    }
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    values.push([name, text]);
    // Not every "true" or 0: masking those would hide the rest of the response.
    if (sensitive && (typeof value === 'string' || (typeof value !== 'boolean' && text.length >= 6))) out.secrets.push(text);
  }
  out.values = Object.fromEntries(values);
  return out;
}


/** True when one of the checks is about the status code. */
export const checksStatus = (checks: string[]): boolean => checks.some((line) => /^\s*status\b/.test(line));

export interface Evaluation extends SavedValues {
  checks: CheckResult[];
  /** It arrived, holds all values to save, passes its checks, and is below 400 unless a check is about the status. */
  ok: boolean;
}

/** Judges the response to a saved request. */
export function evaluate(request: SavedRequest, log: LogData, vars: Variables, secrets: readonly string[] = []): Evaluation {
  if (log.error) return { values: {}, secrets: [], missing: [], checks: [], ok: false };
  const saved = readSaved(request.save ?? {}, log);
  const checks = runChecks(request.checks ?? [], log, { ...vars, ...saved.values }, [...secrets, ...saved.secrets]);
  const refused = log.response.status >= 400 && !checksStatus(request.checks ?? []);
  return { ...saved, checks, ok: !refused && !saved.missing.length && checks.every((c) => c.ok) };
}
