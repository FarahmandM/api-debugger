import {
  LogData,
  REDACTED,
  SENSITIVE_BODY_FIELDS,
  SENSITIVE_HEADERS,
  SENSITIVE_PARTS,
  SENSITIVE_SUFFIXES,
} from './types.js';
import { isRawJson, parseJson } from './body.js';

/** Extra names to mask (headers, body fields and query parameters), on top of the built-in rules. */
export type ExtraNames = readonly string[] | undefined;

const normalize = (name: string) => name.toLowerCase().replace(/[-_\s]/g, '');

/** A name as it is, and the last part of a path like `user[token]` or `auth.pwd`. */
function nameForms(name: string): string[] {
  const n = normalize(name);
  if (!/[.[\]:]/.test(n)) return [n];
  const last = n.split(/[.[\]:]+/).filter(Boolean).pop();
  return last && last !== n ? [n, last] : [n];
}

const headerSet = new Set<string>(SENSITIVE_HEADERS.map(normalize));
const fieldSet = new Set<string>(SENSITIVE_BODY_FIELDS.map(normalize));
const parts = SENSITIVE_PARTS.map(normalize);
const suffixes = SENSITIVE_SUFFIXES.map(normalize);

const matchesPattern = (n: string) => parts.some((p) => n.includes(p)) || suffixes.some((s) => n.endsWith(s));
const isExtra = (n: string, extra: ExtraNames) => !!extra && extra.some((e) => normalize(e) === n);

export function isSensitiveHeader(name: string, extra?: ExtraNames): boolean {
  return nameForms(name).some((n) => headerSet.has(n) || matchesPattern(n) || isExtra(n, extra));
}

export function isSensitiveField(name: string, extra?: ExtraNames): boolean {
  return nameForms(name).some((n) => fieldSet.has(n) || matchesPattern(n) || isExtra(n, extra));
}

/**
 * Values that are secrets whatever they are called: they are masked even in
 * plain text ("Your key is sk_live_..."). Free text can hide a secret in any
 * form, so this catches well-known formats only. The text can come from an
 * attacker, so every pattern must run in linear time: no pattern may rescan
 * the same characters from many starting points (test/security.test.js times them).
 */
const SECRET_VALUE_PATTERNS: { pattern: RegExp; replace: string | ((match: string) => string) }[] = [
  // Authorization schemes inside text, e.g. "Bearer abc..." → "Bearer [REDACTED]"
  // (it must contain a digit or be 16+ characters, so "Bearer authentication" stays readable)
  { pattern: /\b(Bearer|Basic)\s+(?=\S*\d|\S{16})[A-Za-z0-9._~+/-]{8,}=*/gi, replace: `$1 ${REDACTED}` },
  // JSON Web Tokens. Matching starts at the beginning of a word only (linear); a prefix is kept.
  {
    pattern: /(?<![\w-])[\w-]+\.eyJ[\w-]{2,}\.[\w-]*/g,
    replace: (m) => {
      const start = m.indexOf('eyJ');
      return start < m.indexOf('.') - 4 ? m.slice(0, start) + REDACTED : m;
    },
  },
  // Passwords in URLs inside text: postgres://user:password@host
  { pattern: /(:\/\/[^\s/?#@:"'<>]{0,100}:)(?!%5BREDACTED%5D@)[^\s/?#"'<>]{1,200}@/g, replace: `$1${REDACTED}@` },
  // Keys that are sent as the user name: https://key:@host
  { pattern: /(:\/\/)(?!%5BREDACTED%5D:@)[^\s/?#@:"'<>]{1,200}:@/g, replace: `$1${REDACTED}:@` },
  // GitHub, npm, Stripe, Slack, AWS, Google, OpenAI-style and Anthropic keys
  { pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{22,})/g, replace: REDACTED },
  { pattern: /\bnpm_[A-Za-z0-9]{36}\b/g, replace: REDACTED },
  { pattern: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/g, replace: REDACTED },
  { pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, replace: REDACTED },
  { pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replace: REDACTED },
  { pattern: /\bAIza[\w-]{35}/g, replace: REDACTED },
  { pattern: /\bsk-(?:ant-|proj-)?[\w-]{20,}/g, replace: REDACTED },
];

/** PEM private keys. Scans forward once; a key without an END line is masked to the end. */
function redactPrivateKeys(text: string): string {
  const begin = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/g;
  const end = /-----END [A-Z ]{0,40}PRIVATE KEY-----/g;
  let out = '';
  let from = 0;
  for (let match = begin.exec(text); match; match = begin.exec(text)) {
    out += text.slice(from, match.index) + REDACTED;
    end.lastIndex = begin.lastIndex;
    if (!end.exec(text)) return out;
    from = begin.lastIndex = end.lastIndex;
  }
  return out + text.slice(from);
}

/** Masks values that look like well-known secrets (tokens, keys, JWTs) anywhere in a text. */
export function redactSecretsInText(text: string): string {
  let out = redactPrivateKeys(text);
  for (const { pattern, replace } of SECRET_VALUE_PATTERNS) {
    out = typeof replace === 'string' ? out.replace(pattern, replace) : out.replace(pattern, replace);
  }
  return out;
}

/**
 * Masks sensitive names in text that isn't one JSON value or form body:
 * JSON lines, event streams, cut-off JSON, XML, multipart forms, GraphQL
 * arguments, `key=value` pairs. Quantifiers are bounded or start at a word
 * boundary, to stay linear on hostile input.
 */
function redactNamesInText(text: string, depth: number, extra: ExtraNames): string {
  let out = text;
  const sensitive = (name: string) => isSensitiveField(name, extra);

  // JSON lines and server-sent events: each line can be a complete JSON value.
  if (out.includes('\n') || /^data:/.test(out)) {
    out = out
      .split('\n')
      .map((line) => {
        const m = /^(\s{0,20}(?:data:)?\s{0,20})([{[].*[}\]])(\s{0,20})$/.exec(line);
        if (!m) return line;
        try {
          return m[1] + JSON.stringify(redactValue(parseJson(m[2]), new WeakSet(), depth, extra)) + m[3];
        } catch {
          return line;
        }
      })
      .join('\n');
  }
  // multipart/form-data parts
  if (out.includes('form-data')) {
    out = out.replace(
      /(name="([^"\r\n]{1,200})"[^\r\n]{0,500}(?:\r?\n[^\r\n]{1,500}){0,5}\r?\n\r?\n)([\s\S]*?)(?=\r?\n--|$)/g,
      (m, head: string, name: string) => (sensitive(name) ? head + REDACTED : m)
    );
  }
  // "name": "value" (also cut off) and "name": 123
  out = out.replace(
    /"([^"\\\n]{1,200})"(\s{0,20}:\s{0,20})(?:"[^"\\]*(?:\\[\s\S][^"\\]*)*("?)|[^\s,"{}[\]]+)/g,
    (m, name: string, sep: string) => (sensitive(name) ? `"${name}"${sep}"${REDACTED}"` : m)
  );
  // name="value" (XML attributes, headers) and name: "value" (GraphQL)
  out = out.replace(
    /(?<![\w:.-])([\w:.-]{1,100})(\s{0,10}[=:]\s{0,10})"[^"\\]*(?:\\[\s\S][^"\\]*)*"?/g,
    (m, name: string, sep: string) => (sensitive(name) ? `${name}${sep}"${REDACTED}"` : m)
  );
  // <name>value</name>
  out = out.replace(/<([\w:.-]{1,100})((?:\s[^<>]{0,500})?)>([^<]+)(?=<\/)/g, (m, name: string, attrs: string) =>
    sensitive(name) ? `<${name}${attrs}>${REDACTED}` : m
  );
  // name=value
  out = out.replace(/(?<![\w.[\]-])([\w.[\]-]{1,100})=([^\s&;,"'<>]+)/g, (m, name: string, value: string) =>
    sensitive(name) && !value.includes('REDACTED') ? `${name}=${REDACTED}` : m
  );
  return out;
}

const isUrl = (text: string) => /^[a-z][a-z\d+.-]{0,30}:\/\/\S+$/i.test(text);

export function redactHeaders(headers: Record<string, string>, extra?: ExtraNames): Record<string, string> {
  const maskValue = (value: string) =>
    isUrl(value) ? redactUrl(value, extra) : redactSecretsInText(redactNamesInText(value, 0, extra));
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [
      key,
      isSensitiveHeader(key, extra) ? REDACTED : typeof value === 'string' ? maskValue(value) : value,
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
  if (!value || typeof value !== 'object' || isRawJson(value)) return value;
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
      return JSON.stringify(redactValue(parseJson(trimmed), new WeakSet(), depth, extra));
    } catch {
      /* not JSON: treat as text */
    }
  }
  if (isUrl(trimmed)) return redactUrl(trimmed, extra);
  // key=value&key2=value2
  let out = text;
  if (trimmed.includes('=') && !/\s/.test(trimmed)) out = maskQuery(trimmed, extra);
  return redactSecretsInText(redactNamesInText(out, depth, extra));
}

/** Masks the sensitive values of `a=1&b=2`, leaving everything else as it was written. */
function maskQuery(query: string, extra: ExtraNames): string {
  return query
    .split('&')
    .map((part) => {
      const eq = part.indexOf('=');
      if (eq === -1) return part;
      let key = part.slice(0, eq);
      try {
        key = decodeURIComponent(key.replace(/\+/g, ' '));
      } catch {
        /* keep raw key */
      }
      return isSensitiveField(key, extra) ? `${part.slice(0, eq)}=${encodeURIComponent(REDACTED)}` : part;
    })
    .join('&');
}

/**
 * Masks sensitive query and fragment parameters (e.g. `?api_key=...`,
 * `#access_token=...`), the password in `https://user:password@host` URLs,
 * and values that look like well-known secrets anywhere in the URL.
 */
export function redactUrl(input: string, extra?: ExtraNames): string {
  const url = redactSecretsInText(redactUserinfo(input));
  const hashAt = url.indexOf('#');
  const main = hashAt === -1 ? url : url.slice(0, hashAt);
  const hash = hashAt === -1 ? '' : url.slice(hashAt + 1);

  // `path?query`; a fragment can also be only parameters.
  const mask = (text: string, bare: boolean) => {
    const q = text.indexOf('?');
    if (q === -1) return bare ? maskQuery(text, extra) : text;
    return `${text.slice(0, q)}?${maskQuery(text.slice(q + 1), extra)}`;
  };
  return mask(main, false) + (hashAt === -1 ? '' : `#${mask(hash, true)}`);
}

function redactUserinfo(url: string): string {
  // Up to the last @, because a password can hold one too.
  const match = /^([a-z][a-z\d+\-.]*:\/\/)([^/\\?#]*)@/i.exec(url);
  if (!match) return url;
  const userinfo = match[2];
  const colon = userinfo.indexOf(':');
  // A lone user name can be a token too (https://TOKEN@host), so mask it unless a password follows.
  const masked = colon === -1 ? encodeURIComponent(REDACTED) : colon >= userinfo.length - 2 ? `${encodeURIComponent(REDACTED)}${userinfo.slice(colon)}` : `${userinfo.slice(0, colon)}:${encodeURIComponent(REDACTED)}`;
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
  return redactSecretsInText(redactNamesInText(out, 0, extra));
}

/** Undefined when it's nested too deeply to tell what is in it. */
function asText(value: unknown): string | undefined {
  try {
    return typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    return undefined;
  }
}

/**
 * True when a value contains any placeholder API Debugger puts in place of
 * real data: `[REDACTED]`, `[TOO DEEP]`, `[Circular]`, or a whole body
 * replaced by `[BODY TOO LARGE - ...]`, `[UNSERIALIZABLE BODY]` or
 * `[stream]`. Such a value can't be sent again as it is.
 */
export function containsPlaceholder(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string' && /^\[(?:BODY TOO LARGE - [^\]]*|BINARY - \d+ bytes|UNSERIALIZABLE BODY|stream)\]$/.test(value)) return true;
  const text = asText(value);
  if (text === undefined) return true;
  return containsRedacted(text) || text.includes(TOO_DEEP) || text.includes('[Circular]');
}

/** A secret as it is written, and as it looks inside URLs, form bodies and JSON text. */
function spellings(secret: string): string[] {
  if (/^[\w.~-]*$/.test(secret)) return [secret];
  const text = (secret as string & { toWellFormed(): string }).toWellFormed(); // encoding throws on half a surrogate pair
  const url = new URL('http://x/');
  url.search = `?${text}`;
  url.pathname = `/${text}`;
  return [
    secret, encodeURIComponent(text), new URLSearchParams([['', text]]).toString().slice(1),
    url.search.slice(1), url.pathname.slice(1), JSON.stringify(secret).slice(1, -1),
  ].filter((s) => s.length >= 4);
}

/**
 * Masks the given secret values wherever they appear (also URL-encoded), at
 * any depth, whatever their field is called. Used for values that are known
 * to be secret, such as the environment variables a request sent. Values
 * shorter than 4 characters are ignored: masking every "1" helps nobody.
 */
export function redactValues<T>(value: T, secrets: readonly string[]): T {
  const list = [...new Set([...new Set(secrets.filter((s) => s.length >= 4))].flatMap(spellings))]
    .sort((a, b) => b.length - a.length);
  if (!list.length) return value;
  const inText = (text: string) => list.reduce((out, secret) => out.split(secret).join(REDACTED), text);
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === 'string') return inText(v);
    if (!v || typeof v !== 'object' || depth >= MAX_DEPTH || isRawJson(v)) return v;
    if (Array.isArray(v)) return v.map((item) => walk(item, depth + 1));
    return Object.fromEntries(Object.entries(v).map(([k, inner]) => [inText(k), walk(inner, depth + 1)]));
  };
  return walk(value, 0) as T;
}

/** True when a value still contains a redaction placeholder (so it cannot be replayed). */
export function containsRedacted(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  const text = asText(value);
  if (text === undefined) return true;
  return text.includes(REDACTED) || text.includes(encodeURIComponent(REDACTED));
}
