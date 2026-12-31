import { LogData, SavedRequest } from './types.js';
import { isRawJson, parseJson } from './body.js';
import { newRequestId } from './collections.js';
import { formatFormLine } from './form.js';
import { isSensitiveField, isSensitiveHeader } from './redactor.js';
import { Variables } from './environment.js';

/** HTTP Archive 1.2, the format browsers save network traffic in. */
export interface Har {
  log: { version: string; creator: { name: string; version: string }; entries: object[]; [key: string]: unknown };
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObject) : []);
const string = (v: unknown): string => (typeof v === 'string' ? v : '');

export const isHar = (root: unknown): root is Har => isObject(root) && isObject(root.log) && Array.isArray(root.log.entries);

const headerOf = (headers: Record<string, string>, name: string) => Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1];
const pairs = (headers: Record<string, string>) => Object.entries(headers).map(([name, value]) => ({ name, value: String(value) }));
const bodyText = (body: unknown) => (body === undefined ? '' : typeof body === 'string' ? body : (JSON.stringify(body) ?? ''));

function formParams(body: unknown): object[] {
  return Object.entries(isObject(body) ? body : {}).flatMap(([name, value]) =>
    (Array.isArray(value) ? value : [value]).map((v) => {
      const file = /^\[file ([\s\S]*)\]$/.exec(String(v));
      return file ? { name, fileName: file[1] } : { name, value: String(v) };
    })
  );
}

function toHarEntry({ request, response, duration, timestamp, error }: LogData): object {
  // Server middleware logs paths only, but a HAR needs full URLs.
  const host = headerOf(request.headers, 'host');
  const url = request.url.startsWith('/') && host ? `http://${host}${request.url}` : request.url;
  let query: object[] = [];
  try {
    query = [...new URL(url).searchParams].map(([name, value]) => ({ name, value }));
  } catch {
    /* not a full URL */
  }
  const sent = bodyText(request.body);
  const received = bodyText(response.body);
  const mimeType = headerOf(request.headers, 'content-type') ?? '';
  const ended = Date.parse(timestamp);
  const time = Number.isFinite(duration) ? duration : 0; // the log may have been edited
  const started = new Date((Number.isFinite(ended) ? ended : 0) - time);
  return {
    startedDateTime: (Number.isNaN(started.getTime()) ? new Date(0) : started).toISOString(),
    time,
    request: {
      method: request.method,
      url,
      httpVersion: 'HTTP/1.1',
      cookies: [],
      headers: pairs(request.headers),
      queryString: query,
      ...(request.form ? { postData: { mimeType: 'multipart/form-data', params: formParams(request.body), text: '' } } : sent ? { postData: { mimeType, text: sent } } : {}),
      headersSize: -1,
      bodySize: -1,
    },
    response: {
      status: response.status,
      statusText: response.statusText,
      httpVersion: 'HTTP/1.1',
      cookies: [],
      headers: pairs(response.headers),
      content: { size: Buffer.byteLength(received), mimeType: headerOf(response.headers, 'content-type') ?? 'x-unknown', ...(received ? { text: received } : {}) },
      redirectURL: headerOf(response.headers, 'location') ?? '',
      headersSize: -1,
      bodySize: -1,
      ...(error ? { _error: error } : {}),
    },
    cache: {},
    timings: { send: 0, wait: time, receive: 0 },
  };
}

/** Log entries as a HAR, which browsers' developer tools and other API clients can open. Mask them first (`redactLog`). */
export function toHar(logs: LogData[]): Har {
  return { log: { version: '1.2', creator: { name: 'api-debugger', version: '1' }, entries: logs.map(toHarEntry) } };
}

/** Set by the browser or for one page view only. */
const SKIPPED_HEADERS = new Set([
  'host', 'connection', 'content-length', 'accept-encoding', 'accept-language', 'user-agent', 'origin', 'referer', 'cookie', 'te', 'priority',
  'pragma', 'cache-control', 'dnt', 'upgrade-insecure-requests', 'if-none-match', 'if-modified-since', 'alt-used', 'x-client-data', 'keep-alive', 'transfer-encoding',
]);
const STATIC = /^(?:image|font|audio|video)\/|^text\/css|javascript|^application\/(?:wasm|font|x-font|vnd\.ms-fontobject)/i;
const MAX_REQUESTS = 1000;
const MAX_DEPTH = 50;

export interface HarImport {
  name: string;
  requests: SavedRequest[];
  variables: Variables;
  /** What could not be taken over, in words for the user. */
  notes: string[];
}

/** Gives each secret in a recording a variable, so none of them ends up in a collection. */
class Secrets {
  private known = new Map<string, string>();
  private names = new Set<string>();
  /** The last number tried for a name, so many values don't take ever longer. */
  private last = new Map<string, number>();

  /** The placeholder for a value. Another value, or another host, gets another variable. */
  replace(host: string, name: string, value: string | number): string {
    const key = JSON.stringify([host, name, value]);
    let variable = this.known.get(key);
    if (!variable) {
      const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'secret';
      variable = base;
      for (let i = (this.last.get(base) ?? 1) + 1; this.names.has(variable); i++) {
        variable = `${base}_${i}`;
        this.last.set(base, i);
      }
      this.names.add(variable);
      this.known.set(key, variable);
    }
    return `{{${variable}}}`;
  }

  header(host: string, name: string, value: string): string {
    const scheme = /^(Bearer|Basic|Token|Digest)\s+(\S[\s\S]*)$/i.exec(value);
    return scheme ? `${scheme[1]} ${this.replace(host, scheme[1].toLowerCase() === 'bearer' ? 'token' : name, scheme[2])}` : this.replace(host, name, value);
  }

  /** `a=1&password=x` → `a=1&password={{password}}` */
  query(host: string, query: string): string {
    return query
      .split('&')
      .map((part) => {
        const eq = part.indexOf('=');
        if (eq === -1 || eq === part.length - 1) return part;
        let name = part.slice(0, eq);
        try {
          name = decodeURIComponent(name.replace(/\+/g, ' '));
        } catch {
          /* as it is */
        }
        return isSensitiveField(name) ? `${part.slice(0, eq)}=${this.replace(host, name, part.slice(eq + 1))}` : part;
      })
      .join('&');
  }

  json(host: string, text: string): string {
    let changed = false;
    const numbers = new Set<string>();
    // `secret`: the name of the sensitive field that all of this is in.
    const walk = (value: unknown, depth: number, secret?: string): unknown => {
      const isNumber = typeof value === 'number' || isRawJson(value);
      if (secret !== undefined && ((typeof value === 'string' && value) || isNumber)) {
        changed = true;
        const placeholder = this.replace(host, secret, isNumber ? Number(JSON.stringify(value)) : (value as string));
        if (isNumber) numbers.add(placeholder);
        return placeholder;
      }
      if (!value || typeof value !== 'object' || isNumber) return value;
      if (depth > MAX_DEPTH) return secret === undefined ? value : '';
      if (Array.isArray(value)) return value.map((v) => walk(v, depth + 1, secret));
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, walk(v, depth + 1, secret !== undefined || isSensitiveField(k) ? k : undefined)])
      );
    };
    try {
      const result = walk(parseJson(text), 0);
      if (!changed) return text;
      // A number stays one: `"otp": {{otp}}`.
      return JSON.stringify(result, null, 2).replace(/"(\{\{\w+\}\})"/g, (m, placeholder: string) => (numbers.has(placeholder) ? placeholder : m));
    } catch {
      return text;
    }
  }
}

/** The fields of a multipart body that was saved as text, as Chrome does. */
function multipartParams(type: string, text: string): Json[] {
  const boundary = /boundary="?([^";\s]{1,200})/i.exec(type)?.[1];
  if (!boundary) return [];
  return text.split(`--${boundary}`).slice(1, -1).flatMap((part) => {
    const end = part.indexOf('\r\n\r\n');
    const head = part.slice(0, Math.min(end, 2000));
    const name = /[;\s]name="([^"]*)"/i.exec(head)?.[1];
    if (end === -1 || !name) return [];
    const fileName = /[;\s]filename="([^"]*)"/i.exec(head)?.[1];
    return [fileName === undefined ? { name, value: part.slice(end + 4).replace(/\r\n$/, '') } : { name, fileName, contentType: /content-type:\s?([^\r\n;]+)/i.exec(head)?.[1] }];
  });
}

/**
 * Reads the API requests of a HAR file, e.g. "Save all as HAR" in a browser's
 * developer tools. Images, scripts and the like are left out, cookies are
 * dropped, and values that look secret by name become variables.
 */
export function readHar(har: Har): HarImport {
  const entries = list(har.log.entries).filter((e) => isObject(e.request) && /^https?:\/\//i.test(string(e.request.url)));
  const isCall = (e: Json) => /^(?:xhr|fetch)$/i.test(string(e._resourceType));
  const hasCalls = entries.some(isCall);
  const secrets = new Secrets();
  const notes: string[] = [];
  const found: { host: string; request: SavedRequest }[] = [];
  const seen = new Set<string>();
  let left = 0;
  let cookies = false;
  let skippedFields = 0;
  let braces = 0;
  // A page chose this text. Left as it is, {{name}} in it would send your variable.
  const literal = (value: unknown): string => {
    const text = string(value);
    if (!text.includes('{{')) return text;
    braces++;
    return text.replace(/\{(?=\{)/g, '{ ');
  };

  for (const entry of entries) {
    const raw = entry.request as Json;
    const method = string(raw.method).toUpperCase() || 'GET';
    const mime = isObject(entry.response) && isObject(entry.response.content) ? string(entry.response.content.mimeType) : '';
    let url: URL;
    try {
      url = new URL(string(raw.url).replace(/\{/g, '%7B'));
    } catch {
      left++;
      continue;
    }
    if (!/^[A-Z]+$/.test(method) || method === 'OPTIONS' || (hasCalls ? !isCall(entry) : method === 'GET' && STATIC.test(mime))) {
      left++;
      continue;
    }

    if (found.length >= MAX_REQUESTS) {
      left++;
      continue;
    }

    const { host } = url;
    const postData = isObject(raw.postData) ? raw.postData : {};
    const type = string(postData.mimeType);
    const isMultipart = /^multipart\/form-data/i.test(type);
    const listed = list(postData.params);
    const params = (isMultipart && !listed.length ? multipartParams(type, string(postData.text)) : listed).map((p) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, literal(v)])) as Json);
    const isForm = isMultipart && params.length > 0;
    const headers: Record<string, string> = {};
    for (const { name, value: recorded } of list(raw.headers)) {
      const key = string(name);
      const value = literal(recorded);
      const lower = key.toLowerCase();
      if (lower === 'cookie') cookies = true;
      if (!/^[!#$%&'*+.^`|~\w-]+$/.test(key) || SKIPPED_HEADERS.has(lower) || /^(?:sec|proxy)-/.test(lower)) continue;
      if ((lower === 'accept' && value === '*/*') || (lower === 'content-type' && isForm)) continue;
      headers[key] = isSensitiveHeader(key) && value ? secrets.header(host, key, value) : value;
    }

    let body = isForm ? '' : literal(postData.text);
    let form: string[] | undefined;
    if (isForm) {
      form = params.flatMap((p) => {
        const name = string(p.name);
        const value = string(p.value);
        if (!name || /[=\r\n]/.test(name) || (!p.fileName && (value.startsWith('@') || /[\r\n]/.test(value)))) {
          skippedFields++;
          return [];
        }
        if (p.fileName) return [formatFormLine({ name, file: (string(p.fileName).split(/[\\/]/).pop() || 'file').replace(/[\r\n"]/g, '_'), ...(p.contentType ? { type: string(p.contentType).replace(/[\r\n;"]/g, '') } : {}) })];
        return [formatFormLine({ name, value: value && isSensitiveField(name) ? secrets.replace(host, name, value) : value })];
      });
    } else {
      if (!body && params.length) body = params.map((p) => `${encodeURIComponent(string(p.name))}=${encodeURIComponent(string(p.value))}`).join('&');
      body = /x-www-form-urlencoded/i.test(type) ? secrets.query(host, body) : secrets.json(host, body);
    }

    // https://user:password@host
    let auth: string | undefined;
    if ((url.username || url.password) && !Object.keys(headers).some((h) => h.toLowerCase() === 'authorization')) {
      auth = `basic ${secrets.replace(host, 'user', url.username)}:${secrets.replace(host, 'password', url.password)}`;
    }
    url.username = url.password = url.hash = '';
    const at = url.href;
    const q = at.indexOf('?');
    const shownUrl = q === -1 ? at : `${at.slice(0, q)}?${secrets.query(host, at.slice(q + 1))}`;
    const key = JSON.stringify([method, shownUrl, body, form]);
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({
      host,
      request: { id: newRequestId(), name: `${method} ${url.pathname}`, method, url: shownUrl, headers, ...(auth ? { auth } : {}), ...(form?.length ? { form } : body ? { body } : {}) },
    });
  }

  if (!found.length) throw new Error('This HAR file has no API requests');
  const hosts = new Set(found.map((f) => f.host));
  if (left) notes.push(`${left} page file(s), scripts, images and other entries were left out`);
  if (cookies) notes.push('cookies were not imported. Log in with a saved request, and its cookies are kept');
  if (braces) notes.push('{{ in the recorded data became { {, because it would be a variable here');
  if (skippedFields) notes.push(`${skippedFields} form field(s) that can't be written as one line were skipped`);
  return {
    name: found[0].host.replace(/[.:]+/g, '-'),
    // One folder per host, when there are several.
    requests: found.map(({ host, request }) => (hosts.size > 1 ? { ...request, folder: host } : request)),
    variables: {},
    notes,
  };
}
