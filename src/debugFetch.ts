import { DebugOptions, LogData } from './types';
import { Logger } from './logger';

export function createDebugFetch(defaultOptions: DebugOptions = {}) {
  const logger = new Logger(defaultOptions.verbose);
  
  return async function debugFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
    options: DebugOptions = {}
  ): Promise<Response> {
    const startTime = performance.now();
    const mergedOptions = { ...defaultOptions, ...options };
    
    const url = typeof input === 'string' ? input : input.toString();
    const method = init?.method || 'GET';
    
    const request = new Request(input, init);
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key] = value;
    });
    
    let body: unknown;
    if (init?.body) {
      try {
        body = JSON.parse(init.body as string);
      } catch {
        body = init.body;
      }
    }
    
    let response: Response | undefined;
    let error: unknown;
    
    try {
      response = await fetch(input, init);
    } catch (err) {
      error = err;
      throw err;
    } finally {
      const duration = Math.round(performance.now() - startTime);
      
      if (response) {
        const logData: LogData = {
          request: {
            method,
            url,
            headers,
            body: body || undefined,
          },
          response: {
            status: response.status,
            statusText: response.statusText || (error ? 'Error' : ''),
            headers: Object.fromEntries(response.headers.entries()),
            body: await cloneResponse(response),
          },
          duration,
          timestamp: new Date(),
        };
        
        if (mergedOptions.logger) {
          mergedOptions.logger(logData);
        } else {
          logger.log(logData, mergedOptions.redact !== false);
        }
        
        if (mergedOptions.exportJson) {
          await exportToJson(logData, mergedOptions.exportJson);
        }
      }
    }
    
    return response!;
  };
}

async function cloneResponse(response: Response): Promise<unknown> {
  const clone = response.clone();
  try {
    const text = await clone.text();
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  } catch {
    return undefined;
  }
}

async function exportToJson(data: LogData, filepath: string): Promise<void> {
  const fs = await import('fs/promises');
  const timestamp = data.timestamp.toISOString();
  
  let existing: LogData[] = [];
  try {
    const content = await fs.readFile(filepath, 'utf-8');
    existing = JSON.parse(content);
    if (!Array.isArray(existing)) {
      existing = [];
    }
  } catch {
    // TODO
    // file doesn't exist or invalid JSON
  }
  
  existing.push(data);
  await fs.writeFile(filepath, JSON.stringify(existing, null, 2));
}