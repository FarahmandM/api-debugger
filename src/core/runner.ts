import fs from 'node:fs/promises';
import path from 'node:path';
import { Collection, LogData, REDACTED, SavedRequest } from './types.js';
import { interpolate, missingVariables, resolveRequest, Variables } from './environment.js';
import { buildFormData, formFiles, FormPart, resolveForm } from './form.js';
import { CheckResult, checksStatus, readSaved, runChecks } from './checks.js';
import { envPlaceholders, onlyEnv } from './secrets.js';
import { oneLine } from './sanitize.js';
import { executeRequest } from './fetcher.js';
import { parseAuth, withCollectionAuth } from './auth.js';
import { TokenStore } from './oauth.js';
import { CookieJar } from './cookies.js';
import { containsRedacted, redactLog, redactValues } from './redactor.js';

export interface RunItem {
  collection: Collection;
  request: SavedRequest;
}

export interface RunOptions {
  vars?: Variables;
  /** Environment variables the requests may send. Others stop the run before anything is sent. */
  allowEnv?: string[];
  /** Let requests upload files from the current folder (default: false). */
  allowUpload?: boolean;
  /** Stop after the first failure. */
  bail?: boolean;
  /** Keeps cookies between the requests (default: a new jar for the run). `false` ignores them. */
  cookies?: CookieJar | false;
  timeout?: number;
  maxBodyBytes?: number;
  fetch?: typeof fetch;
  /** Called after each request. */
  onResult?: (result: RunResult) => void | Promise<void>;
}

export interface RunResult extends RunItem {
  ok: boolean;
  /** The exchange, **not** redacted. Missing when nothing was sent. */
  log?: LogData;
  checks: CheckResult[];
  /** Why the request failed, apart from its checks. Secrets are masked. */
  error?: string;
  /** Values sent or saved that must be masked wherever they show up. */
  secretValues: string[];
}

/** The request's origin, or undefined when its URL isn't complete. */
export function originOf(url: string): string | undefined {
  try {
    return new URL(withScheme(url)).origin;
  } catch {
    return undefined;
  }
}

export const withScheme = (url: string) => (/^[a-z][a-z\d+\-.]*:\/\//i.test(url) ? url : `http://${url}`);

/** Methods whose body fetch can't send. */
export const hasNoBody = (method: string) => method === 'GET' || method === 'HEAD';

async function isInside(folder: string, file: string): Promise<boolean> {
  // Real paths, so a symlink can't lead out of the folder.
  const [root, target] = await Promise.all([fs.realpath(folder), fs.realpath(file).catch(() => path.resolve(file))]);
  const relative = path.relative(root, target);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** `.env`, `.npmrc`, `.git/config`, ...: what such files hold isn't meant to be uploaded. */
async function isHidden(folder: string, file: string): Promise<boolean> {
  const [root, target] = await Promise.all([fs.realpath(folder), fs.realpath(file).catch(() => path.resolve(file))]);
  return [path.relative(root, target), file].some((p) => p.split(/[\\/]/).some((part) => /^\.[^.]/.test(part)));
}

/** Where an `oauth2` auth gets its token, which is another place that secrets go to. */
export function tokenOriginOf(request: SavedRequest, vars: Variables, env: NodeJS.ProcessEnv): string | undefined {
  try {
    const auth = request.auth ? parseAuth(request.auth) : undefined;
    if (auth?.type !== 'oauth2') return undefined;
    const url = interpolate(auth.url, vars, env);
    return originOf(url) ?? url;
  } catch {
    return undefined; // an invalid auth is reported when it's sent
  }
}

const usedEnv = (request: SavedRequest) => envPlaceholders(request).filter((name) => process.env[name] !== undefined);
const uploads = (request: SavedRequest, vars: Variables, env: NodeJS.ProcessEnv) =>
  request.form && !hasNoBody(request.method) ? formFiles(resolveForm(request.form, vars, env)) : [];

/**
 * What a run would send without permission. A collection can come from
 * someone else, so environment variables and files must be allowed first.
 */
async function blocked(items: RunItem[], vars: Variables, options: RunOptions): Promise<string[]> {
  const problems: string[] = [];
  const envTo = new Map<string, Set<string>>();
  const files = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, key: string, value: string) => map.set(key, (map.get(key) ?? new Set()).add(value));

  for (const { request } of items) {
    // Without environment variables: this is shown.
    const origin = originOf(interpolate(request.url, vars, {})) ?? request.url;
    const tokenOrigin = tokenOriginOf(request, vars, {});
    for (const name of usedEnv(request)) if (!options.allowEnv?.includes(name)) add(envTo, name, tokenOrigin && tokenOrigin !== origin ? `${tokenOrigin} and ${origin}` : origin);
    const env = onlyEnv(usedEnv(request));
    let paths: string[] = [];
    try {
      paths = uploads(request, vars, env);
    } catch (err) {
      problems.push(`${request.name}: ${(err as Error).message}`);
    }
    for (const file of paths) {
      // A path can hold an environment variable too, and this is printed.
      const shown = redactValues(file, Object.values(env) as string[]);
      if (!(await isInside('.', file))) problems.push(`${request.name} uploads ${shown}, which is outside the current folder`);
      else if (await isHidden('.', file)) problems.push(`${request.name} uploads ${shown}, which is a hidden file`);
      else if (!options.allowUpload) add(files, shown, origin);
    }
  }
  for (const [name, origins] of envTo) problems.push(`environment variable ${name} would be sent to ${[...origins].join(', ')}`);
  if (envTo.size) problems.push(`allow this with --allow-env ${[...envTo.keys()].join(',')}`);
  for (const [file, origins] of files) problems.push(`${file} would be uploaded to ${[...origins].join(', ')}`);
  if (files.size) problems.push('allow this with --allow-upload');
  return problems.map(oneLine);
}

/** Thrown by runRequests before anything is sent. */
export class RunBlockedError extends Error {
  constructor(readonly problems: string[]) {
    super(`Nothing was sent:\n${problems.map((p) => `  ${p}`).join('\n')}`);
    this.name = 'RunBlockedError';
  }
}

/**
 * Sends saved requests one after another, runs their checks and hands saved
 * values on to the next ones. Throws RunBlockedError, before sending
 * anything, when a request needs a permission it doesn't have.
 */
export async function runRequests(list: RunItem[], options: RunOptions = {}): Promise<RunResult[]> {
  const items = list.map(({ collection, request }) => ({ collection, request: withCollectionAuth(collection, request) }));
  const cookies = options.cookies === false ? undefined : (options.cookies ?? new CookieJar());
  const fileVars = options.vars ?? {};
  const problems = await blocked(items, fileVars, options);
  if (problems.length) throw new RunBlockedError(problems);

  const tokens = new TokenStore();
  let vars = { ...fileVars };
  const secrets = new Set<string>();
  const results: RunResult[] = [];

  for (const item of items) {
    const { request } = item;
    const envUsed = usedEnv(request);
    for (const name of envUsed) if (process.env[name]) secrets.add(process.env[name]);
    const result: RunResult = { ...item, ok: false, checks: [], secretValues: [] };
    try {
      const log = await send(request, vars, fileVars, onlyEnv(envUsed), { ...options, cookies }, tokens, (values) => values.forEach((v) => secrets.add(v)));
      for (const value of cookies?.secrets() ?? []) secrets.add(value);
      result.log = log;
      if (log.error) throw new Error(redactLog(log).error);

      const { values, secrets: savedSecrets, missing } = readSaved(request.save ?? {}, log);
      vars = { ...vars, ...values };
      for (const value of savedSecrets) secrets.add(value);

      const checks = request.checks ?? [];
      result.checks = runChecks(checks, log, vars, [...secrets]);
      if (missing.length) result.error = `not in the response, so not saved: ${missing.join(', ')}`;
      else if (log.response.status >= 400 && !checksStatus(checks)) result.error = `status ${log.response.status}`;
      result.ok = !result.error && result.checks.every((c) => c.ok);
    } catch (err) {
      result.error = (err as Error).message;
    }
    result.secretValues = [...secrets];
    if (result.error) result.error = redactValues(result.error, result.secretValues);
    result.checks = redactValues(result.checks, result.secretValues);
    results.push(result);
    await options.onResult?.(result);
    if (options.bail && !result.ok) break;
  }
  return results;
}

async function send(request: SavedRequest, vars: Variables, fileVars: Variables, env: NodeJS.ProcessEnv, options: RunOptions, tokens: TokenStore, addSecrets: (values: string[]) => void): Promise<LogData> {
  const { method, url: rawUrl, headers, body, authSecrets, authHeader, tokenRequest } = resolveRequest(request, vars, env);
  const usesEnv = Object.keys(env).length > 0;
  addSecrets(authSecrets);
  if (!request.url.trim()) throw new Error('this request has no URL');
  if (containsRedacted([rawUrl, headers, body, request.form, request.auth, authSecrets])) {
    throw new Error(`it still contains ${REDACTED}. Fill in the real value or a {{variable}}`);
  }
  // Only what the template asked for: a value may itself contain {{...}}.
  const isMissing = (name: string) => interpolate(`{{${name}}}`, vars, env) === `{{${name}}}`;
  const template = [request.url, request.auth ?? '', ...Object.entries(request.headers).flat()].join('\n');
  const missing = missingVariables(template).filter(isMissing);
  if (missing.length) throw new Error(`no value for ${missing.map((n) => `{{${n}}}`).join(', ')}`);

  const url = withScheme(rawUrl);
  const parts: FormPart[] | undefined = request.form && !hasNoBody(method) ? resolveForm(request.form, vars, env) : undefined;
  const files = formFiles(parts ?? []);
  // What was allowed was judged without values from responses, so a server
  // can't redirect a variable or pick a file through one.
  if ((usesEnv || files.length) && originOf(url) !== originOf(interpolate(request.url, fileVars, env))) {
    throw new Error('not sent: its host comes from a response, and it sends environment variables or files');
  }
  if (tokenOriginOf(request, vars, env) !== tokenOriginOf(request, fileVars, env)) {
    throw new Error('not sent: the OAuth token URL comes from a response');
  }
  if (files.join('\n') !== uploads(request, fileVars, env).join('\n')) {
    throw new Error('not sent: the file to upload comes from a response');
  }

  if (tokenRequest) {
    const token = await tokens.get(tokenRequest, { fetch: options.fetch, timeout: options.timeout });
    addSecrets([token]);
    headers.Authorization = `Bearer ${token}`;
  }
  const { data } = await executeRequest(url, {
    method,
    headers: parts ? withoutContentType(headers) : headers,
    body: parts ? await buildFormData(parts) : hasNoBody(method) ? undefined : body || undefined,
    timeout: options.timeout ?? 30_000,
    fetch: options.fetch,
    maxBodyBytes: options.maxBodyBytes,
    cookies: options.cookies || undefined,
    sensitiveHeaders: authHeader ? [authHeader] : [],
    crossOriginRedirects: usesEnv || files.length ? 'stop' : 'follow',
  });
  // Revoked or expired early: the next request gets a new one.
  if (tokenRequest && data.response.status === 401) tokens.forget(tokenRequest);
  return data;
}

/** fetch sets a form's content type itself: it holds the boundary between the parts. */
export const withoutContentType = (headers: Record<string, string>) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'content-type'));
