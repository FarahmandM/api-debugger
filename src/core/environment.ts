import fs from 'node:fs/promises';
import path from 'node:path';
import { SavedRequest } from './types.js';
import { readDataFile } from './files.js';
import { TokenRequest } from './oauth.js';
import { addQuery, applyAuth, isPlaceholder } from './auth.js';

export type Variables = Record<string, string>;

async function readVariables(file: string): Promise<Variables> {
  const raw = JSON.parse(await readDataFile(file));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('not an object of names and values');
  return Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [k, v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v)])
  );
}

/** Environments are files, so their names can't contain path separators. */
const ENVIRONMENT_FILE = /^([\w-][\w.-]*)\.json$/;

/** Names of the environments in `<dataDir>/environments/*.json`, sorted. */
export async function listEnvironments(dataDir: string): Promise<string[]> {
  const files = await fs.readdir(path.join(dataDir, 'environments')).catch(() => [] as string[]);
  return files.flatMap((f) => ENVIRONMENT_FILE.exec(f)?.[1] ?? []).sort((a, b) => a.localeCompare(b));
}

/**
 * Loads the variables for `{{name}}` placeholders from
 * `<dataDir>/environment.json` (missing or invalid → `{}`). With a name, the
 * values in `<dataDir>/environments/<name>.json` are added and win; an
 * unknown or invalid environment throws, so a request never goes out with
 * half of its variables.
 */
export async function loadEnvironment(dataDir: string, name?: string): Promise<Variables> {
  const shared = await readVariables(path.join(dataDir, 'environment.json')).catch(() => ({}));
  if (name === undefined) return shared;
  const known = await listEnvironments(dataDir);
  if (!known.includes(name)) {
    throw new Error(`Unknown environment "${name}". ${known.length ? `Available: ${known.join(', ')}` : `Create ${path.join(dataDir, 'environments', 'dev.json')} to add one`}`);
  }
  const file = path.join(dataDir, 'environments', `${name}.json`);
  try {
    return { ...shared, ...(await readVariables(file)) };
  } catch (err) {
    throw new Error(`Can't read ${file}: ${(err as Error).message}`);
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

/** Placeholders `interpolate` could not fill in. */
export function missingVariables(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]))];
}

/** A request with its placeholders filled in and its `auth` applied. */
export interface ResolvedRequest extends SavedRequest {
  /** Secret parts of its `auth`, to be masked wherever they show up. */
  authSecrets: string[];
  /** The header its `auth` was sent in, if any. */
  authHeader?: string;
  /** With `oauth2`: get a token with this (`TokenStore`) and send it as `Authorization: Bearer <token>`. */
  tokenRequest?: TokenRequest;
}

/**
 * Fills in the URL, headers and body of a saved request, and turns its
 * `auth` into a header or query parameter (a header written in the request
 * wins). Forms are filled in by `resolveForm`.
 */
export function resolveRequest(request: SavedRequest, vars: Variables, env?: NodeJS.ProcessEnv): ResolvedRequest {
  const fill = (text: string) => interpolate(text, vars, env);
  const auth = request.auth ? applyAuth(request.auth, fill) : undefined;
  const headers = Object.entries(request.headers).map(([k, v]) => [fill(k), fill(v)]);
  let url = fill(request.url);
  let authHeader: string | undefined;
  if (auth?.query) url = addQuery(url, encodeURIComponent(auth.query[0]), encodeURIComponent(auth.query[1]));
  if (auth?.header && !headers.some(([k]) => k.toLowerCase() === auth.header![0].toLowerCase())) {
    headers.push(auth.header);
    authHeader = auth.header[0];
  }
  const tokenRequest = headers.some(([k]) => k.toLowerCase() === 'authorization') ? undefined : auth?.token;
  return {
    ...request,
    url,
    headers: Object.fromEntries(headers),
    ...(request.body !== undefined ? { body: fill(request.body) } : {}),
    authSecrets: auth?.secrets.filter((s) => s && !isPlaceholder(s)) ?? [],
    ...(authHeader ? { authHeader } : {}),
    ...(tokenRequest ? { tokenRequest } : {}),
  };
}
