import { LogData } from './types.js';
import { normalizeHeaders } from './headers.js';
import { decodeBytes, parseMaybeJson, toLoggableBody } from './body.js';
import { getStatusText } from './status.js';
import { isSensitiveHeader } from './redactor.js';
import { addCookies, CookieJar } from './cookies.js';

/** Response bodies larger than this are not kept (default for `maxBodyBytes`). */
export const DEFAULT_MAX_BODY_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 20;

export interface FetchResult {
  data: LogData;
  error?: Error;
  /** The response body exactly as received (after content decoding). Missing when it was too large or never arrived. */
  rawBody?: Uint8Array;
  /** The body exceeded `maxBodyBytes` and was not kept. */
  tooLarge?: boolean;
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
  /** Sends cookies from this jar and stores the ones that responses set, also on redirects. */
  cookies?: CookieJar;
  /** More headers to drop when a redirect leads to another origin, on top of the ones that look sensitive. */
  sensitiveHeaders?: string[];
}

/** Placeholder kept instead of a body that exceeded `maxBodyBytes`. */
export const tooLargeBody = (maxBytes: number) => `[BODY TOO LARGE - over ${maxBytes} bytes]`;

interface ReadBody {
  body: unknown;
  raw?: Uint8Array;
  tooLarge?: boolean;
  /** The connection was cut or timed out before the body was complete. */
  error?: unknown;
}

async function readResponseBody(response: Response, maxBytes: number): Promise<ReadBody> {
  if (!response.body) return { body: undefined, raw: new Uint8Array() };
  const chunks: Uint8Array[] = [];
  let size = 0;
  let error: unknown;
  try {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { body: tooLargeBody(maxBytes), tooLarge: true };
      }
      chunks.push(value);
    }
  } catch (err) {
    error = err ?? new Error('response body failed');
  }
  const raw = Buffer.concat(chunks);
  return { body: decodeResponse(raw, response.headers.get('content-type') ?? ''), raw, ...(error ? { error } : {}) };
}

/** Decodes a body using the charset the server declared; unlabelled binary data becomes a placeholder. */
function decodeResponse(raw: Uint8Array, contentType: string): unknown {
  const charset = /charset\s*=\s*"?([\w.:-]+)/i.exec(contentType)?.[1];
  if (charset || /^text\/|json|xml|javascript/i.test(contentType)) {
    try {
      return parseMaybeJson(new TextDecoder(charset ?? 'utf-8').decode(raw));
    } catch {
      /* unknown charset */
    }
  }
  return decodeBytes(raw);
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
  { crossOrigin, cookies, sensitiveHeaders }: { crossOrigin: 'follow' | 'stop'; cookies?: CookieJar; sensitiveHeaders?: string[] }
): Promise<Response> {
  let current = url;
  let method = (init.method ?? 'GET').toUpperCase();
  let headers = new Headers(init.headers);
  let body = init.body;

  for (let hops = 0; ; hops++) {
    // A copy: the next address can get other cookies.
    const sent = new Headers(headers);
    if (cookies) addCookies(sent, cookies, current);
    const response = await fetchImpl(current, { ...init, method, headers: sent, body, redirect: 'manual' });
    cookies?.store(current, response.headers.getSetCookie());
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
      headers = new Headers([...headers].filter(([name]) => !isSensitiveHeader(name, sensitiveHeaders)));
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

/** fetch quotes the value of a header it can't send, which can be a secret: name the header instead. */
function invalidHeader(headers: Record<string, string>): Error | undefined {
  for (const [name, value] of Object.entries(headers)) {
    try {
      new Headers([[name, value]]);
    } catch {
      try {
        new Headers([[name, '']]);
      } catch {
        return new TypeError('fetch failed: a header has an invalid name');
      }
      return new TypeError(`fetch failed: the value of the header "${name}" has characters that can't be sent, such as a line break`);
    }
  }
  return undefined;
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
 * response status of 0, or the real status when only the body failed.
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
    cookies,
    sensitiveHeaders,
    ...requestInit
  } = init;
  const startTime = performance.now();

  const url = input instanceof Request ? input.url : input.toString();
  const method = (requestInit.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const reqHeaders = normalizeHeaders(requestInit.headers ?? (input instanceof Request ? input.headers : undefined));
  const reqBody = toLoggableBody(requestInit.body);

  if (timeout && timeout > 0) {
    // Longer than timers support (about 24 days) is as good as no timeout.
    const timeoutSignal = AbortSignal.timeout(Math.min(Math.ceil(timeout), 2 ** 31 - 1));
    requestInit.signal = requestInit.signal
      ? AbortSignal.any([requestInit.signal, timeoutSignal])
      : timeoutSignal;
  }

  let jarCookies: string[] = [];
  if (cookies) {
    try {
      jarCookies = addCookies(new Headers(reqHeaders), cookies, url);
    } catch {
      /* an invalid URL or header: fetch reports it */
    }
  }

  let error: Error | undefined;
  let status = 0;
  let statusText = getStatusText(0);
  let resHeaders: Record<string, string> = {};
  let resBody: unknown;
  let rawBody: Uint8Array | undefined;
  let tooLarge: boolean | undefined;

  try {
    // Bodies that can only be read once (streams) can't be re-sent after a redirect.
    const replayable = requestInit.body === undefined || requestInit.body === null || typeof requestInit.body === 'string' ||
      requestInit.body instanceof URLSearchParams || requestInit.body instanceof Uint8Array || requestInit.body instanceof ArrayBuffer ||
      requestInit.body instanceof FormData;
    const response =
      input instanceof Request || !replayable || (requestInit.redirect && requestInit.redirect !== 'follow')
        ? await fetchImpl(input, crossOriginRedirects === 'stop' && !requestInit.redirect ? { ...requestInit, redirect: 'manual' } : requestInit)
        : await fetchFollowingSafely(fetchImpl, url, requestInit, { crossOrigin: crossOriginRedirects, cookies, sensitiveHeaders });
    status = response.status;
    statusText = response.statusText || getStatusText(response.status);
    resHeaders = normalizeHeaders(response.headers);
    if (method !== 'HEAD') {
      const read = await readResponseBody(response, maxBodyBytes);
      resBody = read.body;
      rawBody = read.raw;
      tooLarge = read.tooLarge;
      // The status arrived but the body didn't: that's a failure, not an empty response.
      if (read.error) error = describeError(read.error);
    }
  } catch (err) {
    error = invalidHeader(reqHeaders) ?? describeError(err);
  }

  const data: LogData = {
    request: { method, url, headers: reqHeaders, body: reqBody, ...(requestInit.body instanceof FormData ? { form: true as const } : {}), ...(jarCookies.length ? { jarCookies } : {}) },
    response: { status, statusText, headers: resHeaders, body: resBody },
    duration: Math.round(performance.now() - startTime),
    timestamp: new Date().toISOString(),
  };
  if (error) data.error = error.message;

  return { data, error, ...(rawBody ? { rawBody } : {}), ...(tooLarge ? { tooLarge } : {}) };
}
