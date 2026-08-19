import { Request, Response, NextFunction, RequestHandler } from 'express';
import { createDebugFetch } from '../debugFetch';
import { DebugOptions, LogData } from '../types';
import { redactHeaders, redactBody } from '../redactor';

export interface ExpressDebugOptions extends DebugOptions {
  logErrorsOnly?: boolean;
  excludePaths?: string[];
  logRequestBody?: boolean;
  logResponseBody?: boolean;
  maxBodySize?: number;
}

/**
 * Express middleware for debugging HTTP requests and responses
 * 
 * @example
 * ```typescript
 * import express from 'express';
 * import { expressDebugger } from 'api-debugger/middleware/express';
 * 
 * const app = express();
 * app.use(expressDebugger({
 *   verbose: true,
 *   logErrorsOnly: false,
 *   excludePaths: ['/health', '/metrics']
 * }));
 * ```
 */
export function expressDebugger(options: ExpressDebugOptions = {}): RequestHandler {
  const debugFetch = createDebugFetch({
    verbose: options.verbose,
    redact: options.redact !== false,
    exportJson: options.exportJson,
  });

  const logErrorsOnly = options.logErrorsOnly ?? false;
  const excludePaths = options.excludePaths ?? [];
  const logRequestBody = options.logRequestBody ?? true;
  const logResponseBody = options.logResponseBody ?? true;
  const maxBodySize = options.maxBodySize ?? 10240; // 10KB default

  return (req: Request, res: Response, next: NextFunction) => {
    if (excludePaths.some(path => req.path.startsWith(path) || req.path === path)) {
      return next();
    }

    const startTime = performance.now();
    const originalSend = res.send.bind(res);
    const originalJson = res.json.bind(res);
    const originalEnd = res.end.bind(res);

    let responseBody: unknown;
    let responseBodyLogged = false;

    res.send = function(body: any): Response {
      if (!responseBodyLogged && logResponseBody) {
        responseBody = body;
        responseBodyLogged = true;
      }
      return originalSend(body);
    };

    res.json = function(body: any): Response {
      if (!responseBodyLogged && logResponseBody) {
        responseBody = body;
        responseBodyLogged = true;
      }
      return originalJson(body);
    };

    res.end = function(chunk?: any, encoding?: any, cb?: any): Response {
      if (!responseBodyLogged && logResponseBody && chunk) {
        try {
          responseBody = JSON.parse(chunk.toString());
        } catch {
          responseBody = chunk.toString();
        }
        responseBodyLogged = true;
      }
      return originalEnd(chunk, encoding, cb);
    };

    res.on('finish', () => {
      const duration = Math.round(performance.now() - startTime);
      
      if (logErrorsOnly && res.statusCode < 400) {
        return;
      }

      let requestBody: unknown;
      if (logRequestBody && req.body) {
        const bodyStr = JSON.stringify(req.body);
        if (bodyStr.length > maxBodySize) {
          requestBody = `[BODY TOO LARGE - ${bodyStr.length} bytes]`;
        } else {
          requestBody = req.body;
        }
      }

      let responseBodyLogged = responseBody;
      if (responseBodyLogged) {
        const bodyStr = JSON.stringify(responseBodyLogged);
        if (bodyStr.length > maxBodySize) {
          responseBodyLogged = `[BODY TOO LARGE - ${bodyStr.length} bytes]`;
        }
      }

      const logData: LogData = {
        request: {
          method: req.method,
          url: req.originalUrl || req.url,
          headers: req.headers as Record<string, string>,
          body: requestBody,
        },
        response: {
          status: res.statusCode,
          statusText: res.statusMessage || getStatusText(res.statusCode),
          headers: res.getHeaders() as Record<string, string>,
          body: responseBodyLogged,
        },
        duration,
        timestamp: new Date(),
      };

      const logger = options.logger;
      if (logger) {
        logger(logData);
      } else {
        const { Logger } = require('../logger');
        const log = new Logger(options.verbose ?? false);
        log.log(logData, options.redact !== false);
      }

      if (options.exportJson) {
        const fs = require('fs/promises');
        const timestamp = logData.timestamp.toISOString();
        
        fs.readFile(options.exportJson, 'utf-8')
          .then((content: string) => {
            const existing = JSON.parse(content);
            const logs = Array.isArray(existing) ? existing : [];
            logs.push(logData);
            return fs.writeFile(options.exportJson, JSON.stringify(logs, null, 2));
          })
          .catch(() => {
            return fs.writeFile(options.exportJson, JSON.stringify([logData], null, 2));
          })
          .catch(() => {
            // silent fail for export errors
          });
      }
    });

    next();
  };
}

function getStatusText(status: number): string {
  const statusMap: Record<number, string> = {
    100: 'Continue',
    101: 'Switching Protocols',
    102: 'Processing',
    200: 'OK',
    201: 'Created',
    202: 'Accepted',
    203: 'Non-Authoritative Information',
    204: 'No Content',
    205: 'Reset Content',
    206: 'Partial Content',
    207: 'Multi-Status',
    208: 'Already Reported',
    226: 'IM Used',
    300: 'Multiple Choices',
    301: 'Moved Permanently',
    302: 'Found',
    303: 'See Other',
    304: 'Not Modified',
    305: 'Use Proxy',
    307: 'Temporary Redirect',
    308: 'Permanent Redirect',
    400: 'Bad Request',
    401: 'Unauthorized',
    402: 'Payment Required',
    403: 'Forbidden',
    404: 'Not Found',
    405: 'Method Not Allowed',
    406: 'Not Acceptable',
    407: 'Proxy Authentication Required',
    408: 'Request Timeout',
    409: 'Conflict',
    410: 'Gone',
    411: 'Length Required',
    412: 'Precondition Failed',
    413: 'Payload Too Large',
    414: 'URI Too Long',
    415: 'Unsupported Media Type',
    416: 'Range Not Satisfiable',
    417: 'Expectation Failed',
    418: 'I\'m a Teapot',
    421: 'Misdirected Request',
    422: 'Unprocessable Entity',
    423: 'Locked',
    424: 'Failed Dependency',
    425: 'Too Early',
    426: 'Upgrade Required',
    428: 'Precondition Required',
    429: 'Too Many Requests',
    431: 'Request Header Fields Too Large',
    451: 'Unavailable For Legal Reasons',
    500: 'Internal Server Error',
    501: 'Not Implemented',
    502: 'Bad Gateway',
    503: 'Service Unavailable',
    504: 'Gateway Timeout',
    505: 'HTTP Version Not Supported',
    506: 'Variant Also Negotiates',
    507: 'Insufficient Storage',
    508: 'Loop Detected',
    510: 'Not Extended',
    511: 'Network Authentication Required',
  };
  
  return statusMap[status] || 'Unknown';
}
