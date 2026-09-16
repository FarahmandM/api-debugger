import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { DebugOptions, LogData } from '../core/types.js';
import { redactHeaders, redactBody } from '../core/redactor.js';
import chalk from 'chalk';

export interface FastifyDebugOptions extends DebugOptions {
  logErrorsOnly?: boolean;
  excludePaths?: string[];
  logRequestBody?: boolean;
  logResponseBody?: boolean;
  maxBodySize?: number;
  transformLog?: (data: LogData) => LogData | Promise<LogData>;
}

/**
 * Fastify plugin for debugging HTTP requests and responses
 * 
 * @example
 * ```typescript
 * import fastify from 'fastify';
 * import { fastifyDebugger } from 'api-debugger/middleware/fastify';
 * 
 * const app = fastify();
 * app.register(fastifyDebugger, {
 *   verbose: true,
 *   logErrorsOnly: false,
 *   excludePaths: ['/health', '/metrics']
 * });
 * ```
 */
function fastifyDebuggerPlugin(
  fastify: FastifyInstance,
  options: FastifyDebugOptions,
  done: (err?: Error) => void
): void {
  const logErrorsOnly = options.logErrorsOnly ?? false;
  const excludePaths = options.excludePaths ?? [];
  const logRequestBody = options.logRequestBody ?? true;
  const logResponseBody = options.logResponseBody ?? true;
  const maxBodySize = options.maxBodySize ?? 10240; // 10KB default

  fastify.addHook('onResponse', async (request: FastifyRequest, reply: FastifyReply) => {
    const url = request.url || request.raw.url || '';
    const path = url.split('?')[0];
    
    if (excludePaths.some(p => path.startsWith(p) || path === p)) {
      return;
    }

    const startTime = (request as any).__startTime;
    if (!startTime) {
      return;
    }

    const duration = Math.round(performance.now() - startTime);

    if (logErrorsOnly && reply.statusCode < 400) {
      return;
    }

    let requestBody: unknown;
    if (logRequestBody && (request as any).body) {
      try {
        const body = (request as any).body;
        const bodyStr = JSON.stringify(body);
        if (bodyStr.length > maxBodySize) {
          requestBody = `[BODY TOO LARGE - ${bodyStr.length} bytes]`;
        } else {
          requestBody = body;
        }
      } catch {
        requestBody = (request as any).body;
      }
    }

    let responseBody: unknown;
    if (logResponseBody) {
      try {
        const payload = (reply as any).payload || (reply as any).response?.payload;
        if (payload) {
          const payloadStr = typeof payload === 'string' ? payload : JSON.stringify(payload);
          if (payloadStr.length > maxBodySize) {
            responseBody = `[BODY TOO LARGE - ${payloadStr.length} bytes]`;
          } else {
            try {
              responseBody = JSON.parse(payloadStr);
            } catch {
              responseBody = payloadStr;
            }
          }
        }
      } catch {
        // silent fail for body parsing
      }
    }

    const requestHeaders: Record<string, string> = {};
    const reqHeaders = request.headers as Record<string, string | string[]>;
    for (const [key, value] of Object.entries(reqHeaders)) {
      if (value !== undefined) {
        requestHeaders[key] = Array.isArray(value) ? value.join(', ') : String(value);
      }
    }

    const responseHeaders: Record<string, string> = {};
    const resHeaders = reply.getHeaders() as Record<string, any>;
    for (const [key, value] of Object.entries(resHeaders)) {
      if (value !== undefined) {
        responseHeaders[key] = Array.isArray(value) ? value.join(', ') : String(value);
      }
    }

    let statusText = '';
    try {
      statusText = (reply as any).raw?.statusMessage || getStatusText(reply.statusCode);
    } catch {
      statusText = getStatusText(reply.statusCode);
    }

    let logData: LogData = {
      request: {
        method: request.method,
        url: request.url || request.raw.url || '',
        headers: requestHeaders,
        body: requestBody,
      },
      response: {
        status: reply.statusCode,
        statusText: statusText,
        headers: responseHeaders,
        body: responseBody,
      },
      duration,
      timestamp: new Date(),
    };

    if (options.transformLog) {
      logData = await options.transformLog(logData);
    }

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
      
      try {
        const content = await fs.readFile(options.exportJson, 'utf-8');
        const existing = JSON.parse(content);
        const logs = Array.isArray(existing) ? existing : [];
        logs.push(logData);
        await fs.writeFile(options.exportJson, JSON.stringify(logs, null, 2));
      } catch {
        await fs.writeFile(options.exportJson, JSON.stringify([logData], null, 2));
      }
    }
  });

  fastify.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    const url = request.url || request.raw.url || '';
    const path = url.split('?')[0];
    
    if (excludePaths.some(p => path.startsWith(p) || path === p)) {
      return;
    }

    (request as any).__startTime = performance.now();
  });

  done();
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

export const fastifyDebugger = fastifyDebuggerPlugin;

export default fastifyDebuggerPlugin;

module.exports = fastifyDebuggerPlugin;
module.exports.default = fastifyDebuggerPlugin;
module.exports.fastifyDebugger = fastifyDebuggerPlugin;