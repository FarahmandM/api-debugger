import fs from 'node:fs/promises';
import path from 'node:path';
import { Collection, LogData, REDACTED, SavedRequest } from './types.js';
import { interpolate, missingVariables, resolveRequest, Variables } from './environment.js';
import { buildFormData, formFiles, FormPart, resolveForm } from './form.js';
import { CheckResult, checksStatus, evaluate } from './checks.js';
import { backoff, isTransient, parseRetry, sleep } from './retry.js';
import { envPlaceholders, onlyEnv, placeholders } from './secrets.js';
import { oneLine } from './sanitize.js';
import { executeRequest } from './fetcher.js';
import { parseAuth, withCollectionAuth } from './auth.js';
import { TokenStore } from './oauth.js';
import { CookieJar } from './cookies.js';
import { containsRedacted, isSensitiveField, redactLog, redactValues } from './redactor.js';

export interface RunItem {
  collection: Collection;
  request: SavedRequest;
}

export interface RunOptions {
  vars?: Variables;
  /**
   * Runs all requests once per row, with its values as more variables. Every
   * row starts afresh: without the cookies and saved values of the one before.
   */
  data?: Variables[];
  /**
   * Sends a request again, at most this often, when the server can't be
   * reached or is overloaded (408, 429, 502, 503, 504). Not for methods such
   * as POST, which could then do something twice. A request's own `retry` wins.
   */
  retry?: number;
  /** Milliseconds before the first of those tries, doubled for each more (default: 1000). */
  retryDelay?: number;
  /** Keep each `log` in the results (default: true). `onResult` always gets it. */
  keepLogs?: boolean;
  /**
   * Environment variables the requests may send: `NAME`, or
   * `NAME@https://api.example.com` to allow only that host. Others stop the
   * run before anything is sent.
   */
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
  /** Milliseconds it took, with all tries and the waiting between them. */
  duration: number;
  /** How often it was sent. */
  attempts: number;
  /** Which row of `data` it was sent for, from 1. */
  row?: number;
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

/** People paste suggestions into a shell, and a host can hold characters like `$( )`. */
const isPasteable = (origin: string) => /^https?:\/\/[\w.:[\]-]+$/.test(origin);

/** The origins each variable may be sent to, or `'any'`. */
export type AllowedEnv = Map<string, Set<string> | 'any'>;

/**
 * Parses `NAME`, `NAME@api.example.com` (https) and
 * `NAME@http://localhost:3000`. A variable can be listed once per host.
 */
export function parseAllowEnv(entries: readonly string[]): AllowedEnv {
  const allowed: AllowedEnv = new Map();
  for (const entry of entries.map((e) => e.trim()).filter(Boolean)) {
    const at = entry.indexOf('@');
    if (at === -1) {
      allowed.set(entry, 'any');
      continue;
    }
    const name = entry.slice(0, at);
    const host = entry.slice(at + 1);
    let url: URL | undefined;
    try {
      url = new URL(host.includes('://') ? host : `https://${host}`);
    } catch {
      /* reported below */
    }
    if (!name || !host || !url || !/^https?:$/.test(url.protocol) || url.pathname !== '/' || url.search || url.hash || url.username || url.password || url.hostname.includes('*')) {
      throw new Error(`invalid permission "${entry}". Write NAME, NAME@api.example.com or NAME@http://localhost:3000`);
    }
    const known = allowed.get(name);
    if (known !== 'any') allowed.set(name, (known ?? new Set<string>()).add(url.origin));
  }
  return allowed;
}

/**
 * The environment variables each request carries: the ones in it, and the
 * ones behind the values it uses that were saved from an earlier response. A
 * token that a server returned for your secret is worth as much as the secret.
 */
function carriedEnv(items: RunItem[]): { direct: string[]; derived: string[] }[] {
  const behind = new Map<string, Set<string>>();
  return items.map(({ request }) => {
    const direct = usedEnv(request);
    const derived = placeholders(request).flatMap((name) => [...(behind.get(name) ?? [])]).filter((name) => !direct.includes(name));
    for (const name of Object.keys(request.save ?? {})) {
      behind.set(name, new Set([...(behind.get(name) ?? []), ...direct, ...derived]));
    }
    return { direct, derived: [...new Set(derived)] };
  });
}

/**
 * What a run would send without permission. A collection can come from
 * someone else, so environment variables and files must be allowed first.
 */
async function blocked(items: RunItem[], carried: ReturnType<typeof carriedEnv>, rows: Variables[], allowed: AllowedEnv, options: RunOptions): Promise<string[]> {
  const problems = new Set<string>();
  const envTo = new Map<string, Set<string>>();
  const saved = new Set<string>();
  const files = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, key: string, value: string) => map.set(key, (map.get(key) ?? new Set()).add(value));

  // A row of data can change where a request goes, so each one is judged.
  for (const { i, vars } of eachRow(items, rows)) {
    const { request } = items[i];
    const { direct, derived } = carried[i];
    const env = onlyEnv(direct);
    // Each place as it is compared, and as it is shown: without environment variables.
    const origin = originOf(interpolate(request.url, vars, {})) ?? request.url;
    const places = [{ real: originOf(interpolate(request.url, vars, env)), shown: origin }];
    const tokenOrigin = tokenOriginOf(request, vars, env);
    // The token server gets the secret, and the API the token made from it.
    if (tokenOrigin) places.unshift({ real: tokenOrigin, shown: tokenOriginOf(request, vars, {}) ?? tokenOrigin });
    for (const name of [...direct, ...derived]) {
      const to = allowed.get(name);
      if (to === 'any') continue;
      for (const { real, shown } of places) {
        if (real && to?.has(real)) continue;
        add(envTo, name, shown);
        if (derived.includes(name)) saved.add(name);
      }
    }
    let paths: string[] = [];
    try {
      paths = uploads(request, vars, env);
    } catch (err) {
      problems.add(`${request.name}: ${(err as Error).message}`);
    }
    for (const file of paths) {
      // A path can hold an environment variable too, and this is printed.
      const shown = redactValues(file, Object.values(env) as string[]);
      if (!(await isInside('.', file))) problems.add(`${request.name} uploads ${shown}, which is outside the current folder`);
      else if (await isHidden('.', file)) problems.add(`${request.name} uploads ${shown}, which is a hidden file`);
      else if (!options.allowUpload) add(files, shown, origin);
    }
  }
  for (const [name, origins] of envTo) {
    problems.add(`environment variable ${name}${saved.has(name) ? ', or a value saved from its response,' : ''} would be sent to ${[...origins].join(' and ')}`);
  }
  if (envTo.size) {
    const hint = [...envTo].flatMap(([name, origins]) => ([...origins].every(isPasteable) ? [...origins].map((o) => `${name}@${o}`) : [name]));
    problems.add(`if you trust ${hint.length > 1 ? 'these hosts' : 'this host'}, allow it with --allow-env ${hint.join(',')}`);
  }
  for (const [file, origins] of files) problems.add(`${file} would be uploaded to ${[...origins].join(' and ')}`);
  if (files.size) problems.add('allow this with --allow-upload');
  const list = [...problems].map(oneLine);
  // With many rows of data there can be thousands. The end says what to allow.
  return list.length > 30 ? [...list.slice(0, 20), `... and ${list.length - 25} more`, ...list.slice(-5)] : list;
}

function* eachRow(items: RunItem[], rows: Variables[]) {
  for (const i of items.keys()) for (const vars of rows) yield { i, vars };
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
  const rows = options.data?.map((row) => ({ ...options.vars, ...row })) ?? [options.vars ?? {}];
  const allowed = parseAllowEnv(options.allowEnv ?? []);
  const carried = carriedEnv(items);
  const problems = await blocked(items, carried, rows, allowed, options);
  if (problems.length) throw new RunBlockedError(problems);

  const tokens = new TokenStore();
  const results: RunResult[] = [];

  for (const [index, fileVars] of rows.entries()) {
    const cookies = options.cookies === false ? undefined : (options.cookies ?? new CookieJar());
    let vars = { ...fileVars };
    // The environment variables behind each saved value. `blocked` finds most
    // problems before anything is sent, but not values got with a cookie.
    const behind = new Map<string, Set<string>>();
    /** Why something made from these variables may not go to an origin. */
    const refusal = (names: Iterable<string>, origin: string | undefined): string | undefined => {
      if (!origin) return undefined; // reported when it's sent
      const name = [...names].find((n) => allowed.get(n) !== 'any' && !(allowed.get(n) as Set<string> | undefined)?.has(origin));
      return name && `not sent: it uses ${name}, or a value or cookie from its response, which may not go to ${origin}${isPasteable(origin) ? `. If you trust this host, add --allow-env ${name}@${origin}` : ''}`;
    };
    // A column called "password" holds passwords.
    const secrets = new Set(Object.entries(options.data?.[index] ?? {}).flatMap(([name, value]) => (value && isSensitiveField(name) ? [value] : [])));

    for (const [i, item] of items.entries()) {
      const { request } = item;
      const { direct: envUsed, derived } = carried[i];
      const carries = new Set([...envUsed, ...derived, ...placeholders(request).flatMap((name) => [...(behind.get(name) ?? [])])]);
      // A saved value is held to the hosts of the variable behind it.
      const limited = [...carries].some((name) => !envUsed.includes(name) && allowed.get(name) !== 'any');
      let refused: string | undefined;
      for (const name of envUsed) if (process.env[name]) secrets.add(process.env[name]);
      const result: RunResult = { ...item, ok: false, checks: [], secretValues: [], duration: 0, attempts: 0, ...(options.data ? { row: index + 1 } : {}) };
      const start = performance.now();
      try {
        const plan = request.retry ? parseRetry(request.retry) : undefined;
        const env = onlyEnv(envUsed);
        // A host that a response chose is refused by `send`, without suggesting to allow it.
        const fixed = (find: (values: Variables) => string | undefined) => (find(vars) === find(fileVars) ? find(vars) : undefined);
        refused = refusal(carries, fixed((v) => tokenOriginOf(request, v, env))) ?? refusal(carries, fixed((v) => originOf(interpolate(request.url, v, env))));
        if (refused) throw new Error(refused);
        if (cookies) {
          cookies.watch = {
            names: carries,
            check: (names, url) => {
              const reason = refusal(names, originOf(url));
              if (!reason) return;
              refused = reason;
              throw new Error(reason);
            },
          };
        }
        for (;;) {
          const log = await send(request, vars, fileVars, onlyEnv(envUsed), limited, { ...options, cookies }, tokens, (values) => values.forEach((v) => secrets.add(v)));
          if (refused) throw new Error(refused);
          result.attempts++;
          for (const value of cookies?.secrets() ?? []) secrets.add(value);
          const outcome = evaluate(request, log, vars, [...secrets]);
          for (const value of outcome.secrets) secrets.add(value);
          const again = plan ? result.attempts < plan.times : result.attempts <= (options.retry ?? 0) && isTransient(log);
          if (!outcome.ok && again) {
            await sleep(plan ? plan.delay : backoff(log, result.attempts, options.retryDelay));
            continue;
          }

          result.log = log;
          if (log.error) throw new Error(redactLog(log).error);
          vars = { ...vars, ...outcome.values };
          for (const name of Object.keys(outcome.values)) behind.set(name, new Set(carries));
          result.checks = outcome.checks;
          if (outcome.missing.length) result.error = `not in the response, so not saved: ${outcome.missing.join(', ')}`;
          else if (log.response.status >= 400 && !checksStatus(request.checks ?? [])) result.error = `status ${log.response.status}`;
          result.ok = outcome.ok;
          break;
        }
      } catch (err) {
        result.error = (err as Error).message;
      } finally {
        if (cookies) cookies.watch = undefined;
      }
      result.duration = Math.round(performance.now() - start);
      result.secretValues = [...secrets];
      if (result.error) result.error = redactValues(result.error, result.secretValues);
      result.checks = redactValues(result.checks, result.secretValues);
      results.push(result);
      await options.onResult?.(result);
      if (options.keepLogs === false) delete result.log;
      if (options.bail && !result.ok) return results;
    }
  }
  return results;
}

async function send(request: SavedRequest, vars: Variables, fileVars: Variables, env: NodeJS.ProcessEnv, limited: boolean, options: RunOptions, tokens: TokenStore, addSecrets: (values: string[]) => void): Promise<LogData> {
  const { method, url: rawUrl, headers, body, authSecrets, authHeader, tokenRequest } = resolveRequest(request, vars, env);
  const usesEnv = Object.keys(env).length > 0 || limited;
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
