import { LogData } from './types.js';

/** How often a request is sent again until its response passes. */
export interface RetryPlan {
  /** How many times it is sent at most. */
  times: number;
  /** Milliseconds between two of them. */
  delay: number;
}

const UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000 };
const MAX_TIMES = 1000;
const MAX_DELAY = 10 * 60_000;

/** Parses `10 every 2s`: up to 10 tries, 2 seconds apart (default: 1s). */
export function parseRetry(text: string): RetryPlan {
  const m = /^(\d{1,6})(?:\s*(?:times|tries|x))?(?:\s+every\s+(\d{1,6}(?:\.\d{1,3})?)\s*(ms|s|m))?$/i.exec(text.trim());
  if (!m) throw new Error(`Invalid retry "${text.trim()}". Write it like "10 every 2s"`);
  const times = Number(m[1]);
  const delay = m[2] ? Math.round(Number(m[2]) * UNITS[m[3].toLowerCase()]) : 1000;
  if (times < 1 || times > MAX_TIMES) throw new Error(`Invalid retry "${text.trim()}": use 1 to ${MAX_TIMES} tries`);
  if (delay > MAX_DELAY) throw new Error(`Invalid retry "${text.trim()}": wait at most 10m between tries`);
  return { times, delay };
}

/** Waits, or returns early when the signal is aborted. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done);
  });
}

const TRANSIENT = new Set([408, 429, 502, 503, 504]);
/** Sending these twice does no harm. A POST could create something twice. */
const REPEATABLE = new Set(['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']);

/** True when a request failed in a way that may be gone in a moment, and can be sent again safely. */
export const isTransient = ({ request, response, error }: LogData): boolean =>
  REPEATABLE.has(request.method) && (error !== undefined || TRANSIENT.has(response.status));

/** How long to wait before the next try: what the server asks for (at most a minute), or 1, 2, 4, ... seconds. */
export function backoff(log: LogData, attempt: number, base = 1000): number {
  const header = Object.entries(log.response.headers).find(([name]) => name.toLowerCase() === 'retry-after')?.[1];
  if (header) {
    const ms = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
    if (Number.isFinite(ms)) return Math.max(0, Math.min(ms, 60_000));
  }
  return Math.min(base * 2 ** (attempt - 1), 30_000);
}
