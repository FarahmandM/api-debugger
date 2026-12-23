import { LogData } from './types.js';
import { normalizeHeaders } from './headers.js';
import { parseMaybeJson, toLoggableBody } from './body.js';
import { getStatusText } from './status.js';
import { isSensitiveHeader } from './redactor.js';

/** Response bodies larger than this are not kept (default for `maxBodyBytes`). */
export const DEFAULT_MAX_BODY_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 20;

export interface FetchResult {
  data: LogData;
  error?: Error;
}

export interface ExecuteOptions extends RequestInit {
  /** Abort the request after this many milliseconds. */
  timeout?: number;
  /** Alternative fetch implementation (defaults to the global one). */
  fetch?: typeof fetch;
  /**
   * Stop reading a response body after this many bytes and keep a
   * placeholder instead, so a huge response can't exhaust memory
   * (default: 10 MB).
   */
  maxBodyBytes?: number;
  /**
   * What to do when a redirect leads to another origin: `'follow'` (default,
   * without sensitive headers) or `'stop'`, which returns the 3xx response
   * instead. The TUI stops for requests that carry environment variables, so
   * an approved host can't pass them on.
   */
  crossOriginRedirects?: 'follow' | 'stop';
}

/** Placeholder kept instead of a body that exceeded `maxBodyBytes`. */
export const tooLargeBody = (maxBytes: number) => `[BODY TOO LARGE - over ${maxBytes} bytes]`;

async function readResponseBody(response: Response, maxBytes: number): Promise<unknown> {
  try {
    if (!response.body) return parseMaybeJson(await response.text());
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return tooLargeBody(maxBytes);
      }
      chunks.push(value);
    }
    return parseMaybeJson(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}

/**
 * Follows redirects the way fetch does, with one difference: when a redirect
 * leads to another origin, every sensitive header (API keys, tokens, ...) is
 * dropped, not only Authorization and Cookie. Otherwise a redirect could hand
 * an `X-Api-Key` to an unrelated host.
 */
async function fetchFollowingSafely(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  crossOrigin: 'follow' | 'stop' = 'follow'
): Promise<Response> {
  let current = url;
  let method = (init.method ?? 'GET').toUpperCase();
  let headers = new Headers(init.headers);
  let body = init.body;

  for (let hops = 0; ; hops++) {
    const response = await fetchImpl(current, { ...init, method, headers, body, redirect: 'manual' });
    const location = response.headers.get('location');
    if (response.status < 300 || response.status > 399 || response.status === 304 || !location) return response;
    if (hops >= MAX_REDIRECTS) throw new TypeError('fetch failed: too many redirects');

    const next = new URL(location, current);
    if (crossOrigin === 'stop' && next.origin !== new URL(current).origin) return response;
    await response.body?.cancel().catch(() => undefined);

    if (next.protocol !== 'http:' && next.protocol !== 'https:') {
      throw new TypeError(`fetch failed: refusing to follow a redirect to ${next.protocol}`);
    }
    if (next.origin !== new URL(current).origin) {
      headers = new Headers([...headers].filter(([name]) => !isSensitiveHeader(name)));
    }
    // Same rules as fetch: 303 becomes GET, and so does POST after 301/302.
    if ((response.status === 303 && method !== 'HEAD') || ((response.status === 301 || response.status === 302) && method === 'POST')) {
      method = 'GET';
      body = undefined;
      for (const name of ['content-type', 'content-length', 'content-encoding', 'content-language', 'content-location']) {
        headers.delete(name);
      }
    }
    current = next.href;
  }
}

function describeError(err: unknown): Error {
  if (!(err instanceof Error)) return new Error(String(err));
  if (err.name === 'TimeoutError' || err.name === 'AbortError') {
    return Object.assign(new Error(`Request aborted: ${err.message}`), { name: err.name });
  }
  // undici wraps the useful reason (ECONNREFUSED, ENOTFOUND, ...) in `cause`
  const cause = (err as { cause?: { code?: string; message?: string } }).cause;
  if (cause?.message && !err.message.includes(cause.message)) {
    return Object.assign(new Error(`${err.message}: ${cause.message}`), { name: err.name, cause });
  }
  return err;
}

/**
 * Executes an HTTP request and returns structured debug data. Never throws:
 * network failures are reported through `error` (and `data.error`) with a
 * response status of 0.
 */
export async function executeRequest(
  input: RequestInfo | URL,
  init: ExecuteOptions = {}
): Promise<FetchResult> {
  const {
    timeout,
    fetch: fetchImpl = globalThis.fetch,
    maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
    crossOriginRedirects = 'follow',
    ...requestInit
  } = init;
  const startTime = performance.now();

  const url = input instanceof Request ? input.url : input.toString();
  const method = (requestInit.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const reqHeaders = normalizeHeaders(requestInit.headers ?? (input instanceof Request ? input.headers : undefined));
  const reqBody = toLoggableBody(requestInit.body);

  if (timeout && timeout > 0) {
    const timeoutSignal = AbortSignal.timeout(timeout);
    requestInit.signal = requestInit.signal
      ? AbortSignal.any([requestInit.signal, timeoutSignal])
      : timeoutSignal;
  }

  let error: Error | undefined;
  let status = 0;
  let statusText = getStatusText(0);
  let resHeaders: Record<string, string> = {};
  let resBody: unknown;

  try {
    // Bodies that can only be read once (streams) can't be re-sent after a redirect.
    const replayable = requestInit.body === undefined || requestInit.body === null || typeof requestInit.body === 'string' ||
      requestInit.body instanceof URLSearchParams || requestInit.body instanceof Uint8Array || requestInit.body instanceof ArrayBuffer;
    const response =
      input instanceof Request || !replayable || (requestInit.redirect && requestInit.redirect !== 'follow')
        ? await fetchImpl(input, crossOriginRedirects === 'stop' && !requestInit.redirect ? { ...requestInit, redirect: 'manual' } : requestInit)
        : await fetchFollowingSafely(fetchImpl, url, requestInit, crossOriginRedirects);
    status = response.status;
    statusText = response.statusText || getStatusText(response.status);
    resHeaders = normalizeHeaders(response.headers);
    resBody = method === 'HEAD' ? undefined : await readResponseBody(response, maxBodyBytes);
  } catch (err) {
    error = describeError(err);
  }

  const data: LogData = {
    request: { method, url, headers: reqHeaders, body: reqBody },
    response: { status, statusText, headers: resHeaders, body: resBody },
    duration: Math.round(performance.now() - startTime),
    timestamp: new Date().toISOString(),
  };
  if (error) data.error = error.message;

  return { data, error };
}
