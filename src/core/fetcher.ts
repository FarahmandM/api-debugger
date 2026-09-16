// src/core/fetcher.ts
import { LogData } from './types.js';

export interface FetchResult {
  data: LogData;
  error?: Error;
}

/**
 * Helper to safely read and parse a response body without consuming the original stream.
 */
async function parseResponseBody(response: Response): Promise<unknown> {
  try {
    const clone = response.clone();
    const text = await clone.text();
    if (!text) return undefined;
    
    try {
      return JSON.parse(text);
    } catch {
      return text; // Return as plain text if not valid JSON
    }
  } catch {
    return undefined;
  }
}

/**
 * Executes an HTTP request and returns structured debug data.
 */
export async function executeRequest(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<FetchResult> {
  const startTime = performance.now();
  
  const url = typeof input === 'string' ? input : input.toString();
  const method = init?.method?.toUpperCase() || 'GET';
  
  // Normalize request headers
  let reqHeaders: Record<string, string> = {};
  if (init?.headers) {
    if (init.headers instanceof Headers) {
      init.headers.forEach((value, key) => { reqHeaders[key] = value; });
    } else if (Array.isArray(init.headers)) {
      init.headers.forEach(([key, value]) => { reqHeaders[key] = value; });
    } else {
      reqHeaders = init.headers as Record<string, string>;
    }
  }

  // Safely parse request body
  let reqBody: unknown = undefined;
  if (init?.body) {
    try {
      const bodyStr = typeof init.body === 'string' ? init.body : JSON.stringify(init.body);
      reqBody = JSON.parse(bodyStr);
    } catch {
      reqBody = init.body;
    }
  }

  let response: Response | undefined;
  let error: Error | undefined;
  let resStatus = 0;
  let resStatusText = '';
  let resHeaders: Record<string, string> = {};
  let resBody: unknown = undefined;

  try {
    response = await fetch(input, init);
    
    resStatus = response.status;
    resStatusText = response.statusText;
    response.headers.forEach((value, key) => { resHeaders[key] = value; });

    // Use our extracted helper function here!
    resBody = await parseResponseBody(response);

  } catch (err) {
    error = err instanceof Error ? err : new Error(String(err));
    resStatus = 0;
    resStatusText = 'Network Error';
  }

  const duration = Math.round(performance.now() - startTime);

  const data: LogData = {
    request: {
      method,
      url,
      headers: reqHeaders,
      body: reqBody,
    },
    response: {
      status: resStatus,
      statusText: resStatusText,
      headers: resHeaders,
      body: resBody,
    },
    duration,
    timestamp: new Date(),
  };

  return { data, error };
}