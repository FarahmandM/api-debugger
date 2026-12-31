import { LogData } from './types.js';
import { formatBody, isRawJson } from './body.js';

export interface DiffEntry {
  kind: 'added' | 'removed' | 'changed';
  /** Where, written as in checks: `status`, `header.<name>`, `json.items[0].id`, or `line 3` in a text body. */
  path: string;
  before?: string;
  after?: string;
}

export interface DiffOptions {
  /** Compare the response headers too, except `date` (default: false). */
  headers?: boolean;
  /** What to leave out, e.g. `json.updatedAt`, `json.items[*].id` or `header.etag`. */
  ignore?: string[];
}

const MAX_ENTRIES = 1000;
const MAX_DEPTH = 100;
/** Texts are compared line by line up to this many pairs of lines. */
const MAX_PAIRS = 1_000_000;

/** `json.items[*].id` → `['json', 'items', '*', 'id']` */
function parsePattern(text: string): string[] {
  const pattern = text.trim();
  if (pattern === 'status' || pattern === 'body') return [pattern];
  const header = /^header\.(\S+)$/i.exec(pattern);
  if (header) return ['header', header[1].toLowerCase()];
  const path = ['json'];
  const step = /\.([^.[\]\s]+)|\[(\d+|\*)\]|\["([^"]+)"\]/y;
  step.lastIndex = 4;
  while (step.lastIndex < pattern.length && pattern.startsWith('json')) {
    const m = step.exec(pattern);
    if (!m) break;
    path.push(m[1] ?? m[2] ?? m[3]);
    if (step.lastIndex === pattern.length) return path;
  }
  if (pattern === 'json') return path;
  throw new Error(`Can't ignore "${pattern}". Write it like json.items[*].id, header.etag, status or body`);
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v) && !isRawJson(v);
const has = (v: object, key: string) => Object.hasOwn(v, key);

const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function show(value: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(value) ?? 'nothing';
  } catch {
    text = '[TOO DEEP]';
  }
  return short(text, 200);
}

const equalText = (a: unknown, b: unknown) => {
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false; // nested too deeply
  }
};

class Differ {
  readonly entries: DiffEntry[] = [];
  private path: (string | number)[] = [];
  /** Results of `same`: without them, nested values would be compared again at every level. */
  private known = new WeakMap<object, WeakMap<object, boolean>>();

  constructor(private patterns: string[][]) {}

  private get full() {
    return this.entries.length >= MAX_ENTRIES;
  }

  private ignored(): boolean {
    return this.patterns.some((p) => p.length <= this.path.length && p.every((part, i) => part === '*' || part === String(this.path[i])));
  }

  private at<T>(key: string | number, task: () => T): T {
    this.path.push(key);
    const result = task();
    this.path.pop();
    return result;
  }

  private where(): string {
    if (this.path[0] !== 'json') return this.path.map((key) => short(String(key), 100)).join('.');
    // Cut, because a server chooses the names: a huge one would be repeated for every difference.
    return this.path.map((key) => (typeof key === 'string' ? short(key, 100) : key)).reduce<string>((text, key, i) => (i === 0 ? 'json' : typeof key === 'number' ? `${text}[${key}]` : /^[^.[\]\s"]+$/.test(key) ? `${text}.${key}` : `${text}[${JSON.stringify(key)}]`), '');
  }

  private add(before: unknown, after: unknown, kind: DiffEntry['kind']) {
    if (this.full || this.ignored()) return;
    this.entries.push({ kind, path: this.where(), ...(kind === 'added' ? {} : { before: show(before) }), ...(kind === 'removed' ? {} : { after: show(after) }) });
  }

  value(name: string[], before: unknown, after: unknown) {
    this.path = name;
    if (before === undefined && after === undefined) return;
    if (before === undefined) this.add(before, after, 'added');
    else if (after === undefined) this.add(before, after, 'removed');
    else this.compare(before, after, 0);
    this.path = [];
  }

  private same(a: unknown, b: unknown, depth: number): boolean {
    if (a === b || this.ignored()) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    let results = this.known.get(a);
    if (!results) this.known.set(a, (results = new WeakMap()));
    let result = results.get(b);
    if (result === undefined) results.set(b, (result = this.sameObjects(a, b, depth)));
    return result;
  }

  private sameObjects(a: object, b: object, depth: number): boolean {
    if (depth >= MAX_DEPTH) return equalText(a, b);
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => this.at(i, () => this.same(v, b[i], depth + 1)));
    if (isObject(a) && isObject(b)) {
      return (
        Object.keys(a).every((k) => this.at(k, () => (has(b, k) ? this.same(a[k], b[k], depth + 1) : this.ignored()))) &&
        Object.keys(b).every((k) => has(a, k) || this.at(k, () => this.ignored()))
      );
    }
    return Array.isArray(a) === Array.isArray(b) && equalText(a, b); // numbers kept as text
  }

  private compare(a: unknown, b: unknown, depth: number) {
    if (this.full || a === b || this.ignored()) return;
    if (depth < MAX_DEPTH && Array.isArray(a) && Array.isArray(b)) {
      // What is equal at both ends is skipped, so one new item isn't a change of all that follow.
      let start = 0;
      while (start < a.length && start < b.length && this.at(start, () => this.same(a[start], b[start], depth + 1))) start++;
      let endA = a.length;
      let endB = b.length;
      while (endA > start && endB > start && this.at(endB - 1, () => this.same(a[endA - 1], b[endB - 1], depth + 1))) {
        endA--;
        endB--;
      }
      for (let i = start; i < Math.max(endA, endB) && !this.full; i++) {
        this.at(i, () => {
          if (i >= endA) this.add(undefined, b[i], 'added');
          else if (i >= endB) this.add(a[i], undefined, 'removed');
          else this.compare(a[i], b[i], depth + 1);
        });
      }
    } else if (depth < MAX_DEPTH && isObject(a) && isObject(b)) {
      for (const k of Object.keys(a)) this.at(k, () => (has(b, k) ? this.compare(a[k], b[k], depth + 1) : this.add(a[k], undefined, 'removed')));
      for (const k of Object.keys(b)) if (!has(a, k)) this.at(k, () => this.add(undefined, b[k], 'added'));
    } else if (!this.same(a, b, depth)) this.add(a, b, 'changed');
  }

  /** Text bodies, line by line. */
  text(before: string, after: string) {
    if (before === after || this.patterns.some((p) => p[0] === 'body')) return;
    const a = before.split('\n');
    const b = after.split('\n');
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
      endA--;
      endB--;
    }
    const n = endA - start;
    const m = endB - start;
    const add = (kind: 'added' | 'removed', index: number) => {
      if (this.full) return;
      const line = show(kind === 'added' ? b[index] : a[index]);
      this.entries.push({ kind, path: `line ${index + 1}`, ...(kind === 'added' ? { after: line } : { before: line }) });
    };
    // Longest common subsequence of the lines in between.
    const table = n * m <= MAX_PAIRS ? new Uint32Array((n + 1) * (m + 1)) : undefined;
    if (table) {
      for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
          table[i * (m + 1) + j] = a[start + i] === b[start + j] ? table[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(table[(i + 1) * (m + 1) + j], table[i * (m + 1) + j + 1]);
        }
      }
    }
    let i = 0;
    let j = 0;
    while ((i < n || j < m) && !this.full) {
      if (table && i < n && j < m && a[start + i] === b[start + j]) {
        i++;
        j++;
      } else if (i < n && (j >= m || !table || table[(i + 1) * (m + 1) + j] >= table[i * (m + 1) + j + 1])) add('removed', start + i++);
      else add('added', start + j++);
    }
  }
}

/** The differences between two responses, at most 1000. Durations are not compared. */
export function diffLogs(before: LogData, after: LogData, options: DiffOptions = {}): DiffEntry[] {
  const differ = new Differ((options.ignore ?? []).map(parsePattern));
  differ.value(['error'], before.error, after.error);
  differ.value(['status'], before.response.status, after.response.status);
  if (options.headers) {
    const lower = (headers: Record<string, string>) => new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    const a = lower(before.response.headers);
    const b = lower(after.response.headers);
    for (const name of [...new Set([...a.keys(), ...b.keys()])].sort()) if (name !== 'date') differ.value(['header', name], a.get(name), b.get(name));
  }
  const [a, b] = [before.response.body, after.response.body];
  const structured = (v: unknown) => v !== null && typeof v === 'object';
  if (structured(a) || structured(b)) differ.value(['json'], a, b);
  else differ.text(formatBody(a), formatBody(b));
  return differ.entries;
}

/** One line for a difference, e.g. `~ json.name: "Ada" → "Bob"`. Not escaped for a terminal. */
export function formatDiffEntry({ kind, path, before, after }: DiffEntry): string {
  if (kind === 'changed') return `~ ${path}: ${before} → ${after}`;
  return kind === 'added' ? `+ ${path}: ${after}` : `- ${path}: ${before}`;
}

const pathOf = (url: string) => {
  try {
    return new URL(url, 'http://localhost').pathname;
  } catch {
    return url;
  }
};

/**
 * Finds which entries of two log files belong together: in order when both
 * hold the same methods, otherwise by method and path.
 */
export function pairLogs(before: LogData[], after: LogData[]): { before?: LogData; after?: LogData }[] {
  if (before.length === after.length && before.every((log, i) => log.request.method === after[i].request.method)) {
    return before.map((log, i) => ({ before: log, after: after[i] }));
  }
  const key = ({ request }: LogData) => `${request.method} ${pathOf(request.url)}`;
  const waiting = new Map<string, LogData[]>();
  for (const log of [...after].reverse()) {
    const same = waiting.get(key(log));
    if (same) same.push(log);
    else waiting.set(key(log), [log]);
  }
  const used = new Set<LogData>();
  const pairs = before.map((log) => {
    const match = waiting.get(key(log))?.pop();
    if (match) used.add(match);
    return { before: log, after: match };
  });
  return [...pairs, ...after.filter((log) => !used.has(log)).map((log) => ({ after: log }))];
}
