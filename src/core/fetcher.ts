import { LogData } from './types.js';
import { normalizeHeaders } from './headers.js';
import { parseMaybeJson, toLoggableBody } from './body.js';
import { getStatusText } from './status.js';

export interface FetchResult {
  data: LogData;
  error?: Error;
}

export interface ExecuteOptions extends RequestInit {
  /** Abort the request after this many milliseconds. */
  timeout?: number;
  /** Alternative fetch implementation (defaults to the global one). */
  fetch?: typeof fetch;
}

async function readResponseBody(response: Response): Promise<unknown> {
  try {
    const text = await response.clone().text();
    return parseMaybeJson(text);
  } catch {
    return undefined;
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
  const { timeout, fetch: fetchImpl = globalThis.fetch, ...requestInit } = init;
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
    const response = await fetchImpl(input, requestInit);
    status = response.status;
    statusText = response.statusText || getStatusText(response.status);
    resHeaders = normalizeHeaders(response.headers);
    resBody = method === 'HEAD' ? undefined : await readResponseBody(response);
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
