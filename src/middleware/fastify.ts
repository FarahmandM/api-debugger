import type { FastifyInstance, FastifyPluginCallback, FastifyRequest } from 'fastify';
import { LogData } from '../core/types.js';
import { normalizeHeaders } from '../core/headers.js';
import { limitBody, toLoggableBody } from '../core/body.js';
import { getStatusText } from '../core/status.js';
import { report } from '../core/report.js';
import { isExcluded, ServerDebugOptions } from './shared.js';

export interface FastifyDebugOptions extends ServerDebugOptions {
  /**
   * Modify (or enrich) a log entry before it is redacted and reported.
   *
   * ⚠️ It receives the **unredacted** entry: real `Authorization` headers,
   * cookies, tokens and full bodies. Running before redaction means fields you
   * add are masked too, but whatever this function does with the data itself
   * (log it, send it somewhere) is not redacted. Return a new entry; if it
   * throws or returns something that isn't an entry, the original is used.
   */
  transformLog?: (data: LogData) => LogData | Promise<LogData>;
}

interface DebugState {
  start: number;
  payload?: unknown;
}

const state = new WeakMap<FastifyRequest, DebugState>();

/**
 * Fastify plugin that logs every request/response pair. It is registered
 * without encapsulation, so it sees routes from the whole application.
 *
 * @example
 * ```typescript
 * app.register(fastifyDebugger, { verbose: true, excludePaths: ['/health'] });
 * ```
 */
const fastifyDebuggerPlugin: FastifyPluginCallback<FastifyDebugOptions> = (
  fastify: FastifyInstance,
  options: FastifyDebugOptions,
  done
) => {
  const logErrorsOnly = options.logErrorsOnly ?? false;
  const excludePaths = options.excludePaths ?? [];
  const logRequestBody = options.logRequestBody ?? true;
  const logResponseBody = options.logResponseBody ?? true;
  const maxBodySize = options.maxBodySize ?? 10240;

  const pathOf = (request: FastifyRequest) => (request.raw.url ?? request.url ?? '').split('?')[0];

  fastify.addHook('onRequest', async (request) => {
    if (isExcluded(pathOf(request), excludePaths)) return;
    state.set(request, { start: performance.now() });
  });

  fastify.addHook('onSend', async (request, _reply, payload) => {
    const entry = state.get(request);
    if (entry && logResponseBody) entry.payload = payload;
    return payload;
  });

  fastify.addHook('onResponse', async (request, reply) => {
    const entry = state.get(request);
    if (!entry) return;
    state.delete(request);
    if (logErrorsOnly && reply.statusCode < 400) return;

    let data: LogData = {
      request: {
        method: request.method,
        url: request.raw.url ?? request.url,
        headers: normalizeHeaders(request.headers),
        body: logRequestBody ? limitBody(toLoggableBody(request.body), maxBodySize) : undefined,
      },
      response: {
        status: reply.statusCode,
        statusText: reply.raw.statusMessage || getStatusText(reply.statusCode),
        headers: normalizeHeaders(reply.getHeaders()),
        body: logResponseBody ? limitBody(toLoggableBody(entry.payload), maxBodySize) : undefined,
      },
      duration: Math.round(performance.now() - entry.start),
      timestamp: new Date().toISOString(),
    };

    if (options.transformLog) {
      try {
        const transformed = await options.transformLog(data);
        if (transformed && typeof transformed === 'object' && transformed.request && transformed.response) {
          data = transformed;
        } else {
          request.log.warn('api-debugger transformLog did not return a log entry; using the original');
        }
      } catch (err) {
        request.log.error({ err }, 'api-debugger transformLog failed');
      }
    }

    await report(data, options);
  });

  done();
};

// Same effect as wrapping with `fastify-plugin`: skip encapsulation so the
// hooks apply to every route, without an extra runtime dependency.
const meta = fastifyDebuggerPlugin as unknown as Record<symbol, unknown>;
meta[Symbol.for('skip-override')] = true;
meta[Symbol.for('fastify.display-name')] = 'api-debugger';
meta[Symbol.for('plugin-meta')] = { name: 'api-debugger', fastify: '>=4' };

export const fastifyDebugger = fastifyDebuggerPlugin;
export default fastifyDebuggerPlugin;
