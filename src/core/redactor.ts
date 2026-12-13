import {
  LogData,
  REDACTED,
  SENSITIVE_BODY_FIELDS,
  SENSITIVE_HEADERS,
  SENSITIVE_SUFFIXES,
} from './types.js';

const normalize = (name: string) => name.toLowerCase().replace(/[-_\s]/g, '');

const headerSet = new Set<string>(SENSITIVE_HEADERS.map(normalize));
const fieldSet = new Set<string>(SENSITIVE_BODY_FIELDS.map(normalize));
const suffixes = SENSITIVE_SUFFIXES.map(normalize);

const matchesPattern = (n: string) =>
  n.startsWith('password') || suffixes.some((s) => n.endsWith(s));

export function isSensitiveHeader(name: string): boolean {
  const n = normalize(name);
  return headerSet.has(n) || matchesPattern(n);
}

export function isSensitiveField(name: string): boolean {
  const n = normalize(name);
  return fieldSet.has(n) || matchesPattern(n);
}

export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const redacted: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    redacted[key] = isSensitiveHeader(key) ? REDACTED : value;
  }
  return redacted;
}

/**
 * Deep-copies a body, masking sensitive fields at any depth. Strings that are
 * JSON or `application/x-www-form-urlencoded` are parsed, masked and
 * re-serialized; other strings are returned unchanged.
 */
export function redactBody(body: unknown): unknown {
  return redactValue(body, new WeakSet());
}

function redactValue(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') return redactString(value);
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    out[key] = isSensitiveField(key) ? REDACTED : redactValue(inner, seen);
  }
  return out;
}

function redactString(text: string): string {
  const trimmed = text.trim();
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      return JSON.stringify(redactValue(JSON.parse(trimmed), new WeakSet()));
    } catch {
      return text;
    }
  }
  // key=value&key2=value2
  if (/^[^\s=&]+=[^\s&]*(&[^\s=&]+=[^\s&]*)*$/.test(trimmed)) {
    const params = new URLSearchParams(trimmed);
    let changed = false;
    for (const key of [...new Set(params.keys())]) {
      if (isSensitiveField(key)) {
        params.set(key, REDACTED);
        changed = true;
      }
    }
    return changed ? params.toString() : text;
  }
  return text;
}

/** Masks sensitive query parameters (e.g. `?api_key=...&token=...`). */
export function redactUrl(url: string): string {
  const q = url.indexOf('?');
  if (q === -1) return url;
  const hashIdx = url.indexOf('#', q);
  const query = url.slice(q + 1, hashIdx === -1 ? undefined : hashIdx);
  const hash = hashIdx === -1 ? '' : url.slice(hashIdx);
  const parts = query.split('&').map((part) => {
    const eq = part.indexOf('=');
    if (eq === -1) return part;
    let key = part.slice(0, eq);
    try {
      key = decodeURIComponent(key.replace(/\+/g, ' '));
    } catch {
      /* keep raw key */
    }
    return isSensitiveField(key) ? `${part.slice(0, eq)}=${encodeURIComponent(REDACTED)}` : part;
  });
  return `${url.slice(0, q)}?${parts.join('&')}${hash}`;
}

/** Returns a redacted copy of a whole log entry. */
export function redactLog(data: LogData): LogData {
  return {
    ...data,
    request: {
      ...data.request,
      url: redactUrl(data.request.url),
      headers: redactHeaders(data.request.headers),
      body: redactBody(data.request.body),
    },
    response: {
      ...data.response,
      headers: redactHeaders(data.response.headers),
      body: redactBody(data.response.body),
    },
  };
}

/** True when a value still contains a redaction placeholder (so it cannot be replayed). */
export function containsRedacted(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.includes(REDACTED) || text.includes(encodeURIComponent(REDACTED));
}
