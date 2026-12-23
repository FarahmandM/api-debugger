import {
  LogData,
  REDACTED,
  SENSITIVE_BODY_FIELDS,
  SENSITIVE_HEADERS,
  SENSITIVE_PARTS,
  SENSITIVE_SUFFIXES,
} from './types.js';

/** Extra names to mask (headers, body fields and query parameters), on top of the built-in rules. */
export type ExtraNames = readonly string[] | undefined;

const normalize = (name: string) => name.toLowerCase().replace(/[-_\s]/g, '');

const headerSet = new Set<string>(SENSITIVE_HEADERS.map(normalize));
const fieldSet = new Set<string>(SENSITIVE_BODY_FIELDS.map(normalize));
const parts = SENSITIVE_PARTS.map(normalize);
const suffixes = SENSITIVE_SUFFIXES.map(normalize);

const matchesPattern = (n: string) => parts.some((p) => n.includes(p)) || suffixes.some((s) => n.endsWith(s));
const isExtra = (n: string, extra: ExtraNames) => !!extra && extra.some((e) => normalize(e) === n);

export function isSensitiveHeader(name: string, extra?: ExtraNames): boolean {
  const n = normalize(name);
  return headerSet.has(n) || matchesPattern(n) || isExtra(n, extra);
}

export function isSensitiveField(name: string, extra?: ExtraNames): boolean {
  const n = normalize(name);
  return fieldSet.has(n) || matchesPattern(n) || isExtra(n, extra);
}

/**
 * Values that are secrets whatever they are called: they are masked even in
 * plain text ("Your key is sk_live_..."). Free text can hide a secret in any
 * form, so this catches well-known formats only. Every pattern starts with a
 * fixed prefix and uses simple character classes, so it runs in linear time.
 */
const SECRET_VALUE_PATTERNS: { pattern: RegExp; keep?: string }[] = [
  // PEM private keys
  { pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  // Authorization schemes inside text, e.g. "Bearer abc..." → "Bearer [REDACTED]"
  // (it must contain a digit or be 16+ characters, so "Bearer authentication" stays readable)
  { pattern: /\b(Bearer|Basic)\s+(?=\S*\d|\S{16})[A-Za-z0-9._~+/-]{8,}=*/gi, keep: '$1 ' },
  // JSON Web Tokens
  { pattern: /\beyJ[\w-]{2,}\.eyJ[\w-]{2,}\.[\w-]*/g },
  // GitHub, npm, Stripe, Slack, AWS, Google, OpenAI-style and Anthropic keys
  { pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{22,})/g },
  { pattern: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { pattern: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g },
  { pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { pattern: /\bAIza[\w-]{35}/g },
  { pattern: /\bsk-(?:ant-|proj-)?[\w-]{20,}/g },
];

/** Masks values that look like well-known secrets (tokens, keys, JWTs) anywhere in a text. */
export function redactSecretsInText(text: string): string {
  let out = text;
  for (const { pattern, keep } of SECRET_VALUE_PATTERNS) {
    out = out.replace(pattern, keep ? `${keep}${REDACTED}` : REDACTED);
  }
  return out;
}

export function redactHeaders(headers: Record<string, string>, extra?: ExtraNames): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [
      key,
      isSensitiveHeader(key, extra) ? REDACTED : typeof value === 'string' ? redactSecretsInText(value) : value,
    ])
  );
}

/** Nesting deeper than this is replaced, so hostile input can't overflow the stack. */
const MAX_DEPTH = 100;
export const TOO_DEEP = '[TOO DEEP]';

/**
 * Deep-copies a body, masking sensitive fields at any depth. Strings that are
 * JSON or `application/x-www-form-urlencoded` are parsed, masked and
 * re-serialized; in other strings, values that look like well-known secrets
 * (JWTs, `Bearer ...`, API keys) are masked.
 */
export function redactBody(body: unknown, extra?: ExtraNames): unknown {
  return redactValue(body, new WeakSet(), 0, extra);
}

function redactValue(value: unknown, seen: WeakSet<object>, depth: number, extra: ExtraNames): unknown {
  if (typeof value === 'string') return redactString(value, depth, extra);
  if (!value || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return TOO_DEEP;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, seen, depth + 1, extra));
  }

  // fromEntries defines keys, so a "__proto__" key stays a plain key.
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, inner]) => [
      key,
      isSensitiveField(key, extra) ? REDACTED : redactValue(inner, seen, depth + 1, extra),
    ])
  );
}

function redactString(text: string, depth: number, extra: ExtraNames): string {
  const trimmed = text.trim();
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      return JSON.stringify(redactValue(JSON.parse(trimmed), new WeakSet(), depth, extra));
    } catch {
      /* not JSON: treat as text */
    }
  }
  // key=value&key2=value2
  if (/^[^\s=&]+=[^\s&]*(&[^\s=&]+=[^\s&]*)*$/.test(trimmed)) {
    const params = new URLSearchParams(trimmed);
    let changed = false;
    for (const key of [...new Set(params.keys())]) {
      if (isSensitiveField(key, extra)) {
        params.set(key, REDACTED);
        changed = true;
      }
    }
    if (changed) return params.toString();
  }
  return redactSecretsInText(text);
}

/**
 * Masks sensitive query parameters (e.g. `?api_key=...&token=...`), the
 * password in `https://user:password@host` URLs, and values that look like
 * well-known secrets anywhere in the URL.
 */
export function redactUrl(input: string, extra?: ExtraNames): string {
  const url = redactSecretsInText(redactUserinfo(input));
  const q = url.indexOf('?');
  if (q === -1) return url;
  const hashIdx = url.indexOf('#', q);
  const query = url.slice(q + 1, hashIdx === -1 ? undefined : hashIdx);
  const hash = hashIdx === -1 ? '' : url.slice(hashIdx);
  const params = query.split('&').map((part) => {
    const eq = part.indexOf('=');
    if (eq === -1) return part;
    let key = part.slice(0, eq);
    try {
      key = decodeURIComponent(key.replace(/\+/g, ' '));
    } catch {
      /* keep raw key */
    }
    return isSensitiveField(key, extra) ? `${part.slice(0, eq)}=${encodeURIComponent(REDACTED)}` : part;
  });
  return `${url.slice(0, q)}?${params.join('&')}${hash}`;
}

function redactUserinfo(url: string): string {
  const match = /^([a-z][a-z\d+\-.]*:\/\/)([^/?#@]*)@/i.exec(url);
  if (!match) return url;
  const userinfo = match[2];
  const colon = userinfo.indexOf(':');
  // A lone user name can be a token too (https://TOKEN@host), so mask it unless a password follows.
  const masked = colon === -1 ? encodeURIComponent(REDACTED) : `${userinfo.slice(0, colon)}:${encodeURIComponent(REDACTED)}`;
  return `${match[1]}${masked}@${url.slice(match[0].length)}`;
}

/** Returns a redacted copy of a whole log entry. `extra` adds names to mask. */
export function redactLog(data: LogData, extra?: ExtraNames): LogData {
  return {
    ...data,
    request: {
      ...data.request,
      url: redactUrl(data.request.url, extra),
      headers: redactHeaders(data.request.headers, extra),
      body: redactBody(data.request.body, extra),
    },
    response: {
      ...data.response,
      headers: redactHeaders(data.response.headers, extra),
      body: redactBody(data.response.body, extra),
    },
    ...(data.error !== undefined ? { error: redactError(data.error, data.request.url, extra) } : {}),
  };
}

/** Error messages can quote the request URL (e.g. Node's "...includes credentials: <url>"). */
function redactError(error: string, url: string, extra: ExtraNames): string {
  let out = error;
  const forms = new Set([url]);
  try {
    forms.add(new URL(url).href);
  } catch {
    /* not a full URL */
  }
  for (const form of forms) {
    if (form) out = out.split(form).join(redactUrl(form, extra));
  }
  return redactSecretsInText(out);
}

/**
 * True when a value contains any placeholder API Debugger puts in place of
 * real data: `[REDACTED]`, `[TOO DEEP]`, `[Circular]`, or a whole body
 * replaced by `[BODY TOO LARGE - ...]`, `[UNSERIALIZABLE BODY]` or
 * `[stream]`. Such a value can't be sent again as it is.
 */
export function containsPlaceholder(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string' && /^\[(?:BODY TOO LARGE - [^\]]*|UNSERIALIZABLE BODY|stream)\]$/.test(value)) return true;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return containsRedacted(text) || text.includes(TOO_DEEP) || text.includes('[Circular]');
}

/**
 * Masks the given secret values wherever they appear (also URL-encoded), at
 * any depth, whatever their field is called. Used for values that are known
 * to be secret, such as the environment variables a request sent. Values
 * shorter than 4 characters are ignored: masking every "1" helps nobody.
 */
export function redactValues<T>(value: T, secrets: readonly string[]): T {
  const list = [...new Set(secrets.filter((s) => s.length >= 4))]
    .flatMap((s) => [s, encodeURIComponent(s)])
    .sort((a, b) => b.length - a.length);
  if (!list.length) return value;
  const inText = (text: string) => list.reduce((out, secret) => out.split(secret).join(REDACTED), text);
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === 'string') return inText(v);
    if (!v || typeof v !== 'object' || depth >= MAX_DEPTH) return v;
    if (Array.isArray(v)) return v.map((item) => walk(item, depth + 1));
    return Object.fromEntries(Object.entries(v).map(([k, inner]) => [inText(k), walk(inner, depth + 1)]));
  };
  return walk(value, 0) as T;
}

/** True when a value still contains a redaction placeholder (so it cannot be replayed). */
export function containsRedacted(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.includes(REDACTED) || text.includes(encodeURIComponent(REDACTED));
}
