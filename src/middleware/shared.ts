import { DebugOptions } from '../core/types.js';

export interface ServerDebugOptions extends DebugOptions {
  /** Only log responses with status >= 400 (default: false). */
  logErrorsOnly?: boolean;
  /** Paths (prefix match) that are never logged, e.g. `['/health']`. */
  excludePaths?: string[];
  /** Capture request bodies (default: true). */
  logRequestBody?: boolean;
  /** Capture response bodies (default: true). */
  logResponseBody?: boolean;
  /** Bodies larger than this many bytes are replaced by a placeholder (default: 10 KB). */
  maxBodySize?: number;
}

/** `/health` excludes `/health` and `/health/live`, but not `/healthy`. */
export function isExcluded(path: string, excludePaths: string[]): boolean {
  return excludePaths.some((p) => {
    const prefix = p.endsWith('/') && p.length > 1 ? p.slice(0, -1) : p;
    return path === prefix || prefix === '/' || path.startsWith(`${prefix}/`);
  });
}
