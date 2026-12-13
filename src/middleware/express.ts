import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { LogData } from '../core/types.js';
import { normalizeHeaders } from '../core/headers.js';
import { limitBody, toLoggableBody } from '../core/body.js';
import { getStatusText } from '../core/status.js';
import { report } from '../core/report.js';
import { isExcluded, ServerDebugOptions } from './shared.js';

export type ExpressDebugOptions = ServerDebugOptions;

/**
 * Express middleware that logs every request/response pair.
 *
 * Register it after your body parser (e.g. `express.json()`) so request
 * bodies are available.
 *
 * @example
 * ```typescript
 * app.use(express.json());
 * app.use(expressDebugger({ verbose: true, excludePaths: ['/health'] }));
 * ```
 */
export function expressDebugger(options: ExpressDebugOptions = {}): RequestHandler {
  const logErrorsOnly = options.logErrorsOnly ?? false;
  const excludePaths = options.excludePaths ?? [];
  const logRequestBody = options.logRequestBody ?? true;
  const logResponseBody = options.logResponseBody ?? true;
  const maxBodySize = options.maxBodySize ?? 10240;

  return (req: Request, res: Response, next: NextFunction) => {
    if (isExcluded(req.path, excludePaths)) return next();

    const startTime = performance.now();
    let responseBody: unknown;
    let captured = false;
    const capture = (body: unknown) => {
      if (!captured && logResponseBody && body !== undefined) {
        responseBody = toLoggableBody(body);
        captured = true;
      }
    };

    if (logResponseBody) {
      const originalJson = res.json.bind(res);
      const originalSend = res.send.bind(res);
      const originalEnd = res.end.bind(res) as (...args: unknown[]) => Response;

      res.json = (body?: unknown): Response => {
        capture(body);
        return originalJson(body);
      };
      res.send = (body?: unknown): Response => {
        capture(body);
        return originalSend(body);
      };
      res.end = ((...args: unknown[]): Response => {
        const chunk = args[0];
        if (chunk !== undefined && typeof chunk !== 'function') capture(chunk);
        return originalEnd(...args);
      }) as Response['end'];
    }

    let done = false;
    const finish = (aborted: boolean) => {
      if (done) return;
      done = true;
      if (logErrorsOnly && res.statusCode < 400 && !aborted) return;

      const data: LogData = {
        request: {
          method: req.method,
          url: req.originalUrl || req.url,
          headers: normalizeHeaders(req.headers),
          body: logRequestBody ? limitBody(toLoggableBody(req.body), maxBodySize) : undefined,
        },
        response: {
          status: res.statusCode,
          statusText: res.statusMessage || getStatusText(res.statusCode),
          headers: normalizeHeaders(res.getHeaders()),
          body: captured ? limitBody(responseBody, maxBodySize) : undefined,
        },
        duration: Math.round(performance.now() - startTime),
        timestamp: new Date().toISOString(),
      };
      if (aborted) data.error = 'Client closed the connection before the response finished';

      void report(data, options);
    };

    res.on('finish', () => finish(false));
    res.on('close', () => {
      if (!res.writableFinished) finish(true);
    });

    next();
  };
}

export default expressDebugger;
