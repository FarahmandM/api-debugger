import fs from 'node:fs/promises';
import path from 'node:path';
import { SavedRequest } from './types.js';

export type Variables = Record<string, string>;

/**
 * Loads `<dataDir>/environment.json`, a flat `{ "name": "value" }` map used
 * for `{{name}}` placeholders. Missing file → `{}`.
 */
export async function loadEnvironment(dataDir: string): Promise<Variables> {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(dataDir, 'environment.json'), 'utf-8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, String(v)]));
  } catch {
    return {};
  }
}

const PLACEHOLDER = /\{\{\s*([\w.$-]+)\s*\}\}/g;

/**
 * Names of the environment variables that `interpolate` would read from
 * `text` (its `{{$env.NAME}}` placeholders). Uses the same pattern as
 * `interpolate`, so nothing it fills in can be missed.
 */
export function envNames(text: string): string[] {
  const names = [...text.matchAll(PLACEHOLDER)].map((m) => m[1]).filter((n) => n.startsWith('$env.')).map((n) => n.slice(5));
  return [...new Set(names)];
}

/**
 * Replaces `{{name}}` with a variable and `{{$env.NAME}}` with an environment
 * variable. Unknown placeholders are left as they are.
 */
export function interpolate(text: string, vars: Variables, env: NodeJS.ProcessEnv = process.env): string {
  return text.replace(PLACEHOLDER, (match, name: string) => {
    if (name.startsWith('$env.')) {
      const value = env[name.slice(5)];
      return value === undefined ? match : value;
    }
    return Object.prototype.hasOwnProperty.call(vars, name) ? vars[name] : match;
  });
}

/** Applies interpolate to every part of a saved request. */
export function resolveRequest(request: SavedRequest, vars: Variables, env?: NodeJS.ProcessEnv): SavedRequest {
  return {
    ...request,
    url: interpolate(request.url, vars, env),
    headers: Object.fromEntries(
      Object.entries(request.headers).map(([k, v]) => [interpolate(k, vars, env), interpolate(v, vars, env)])
    ),
    ...(request.body !== undefined ? { body: interpolate(request.body, vars, env) } : {}),
  };
}
