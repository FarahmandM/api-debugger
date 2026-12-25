import fs from 'node:fs/promises';
import { executeRequest } from './core/fetcher.js';
import { sanitizeForTerminal } from './core/sanitize.js';
import { parseHeaderLines } from './core/headers.js';
import { formatLog } from './core/logger.js';
import { exportToJson } from './core/history.js';
import { redactLog, redactValues } from './core/redactor.js';
import { formatBody } from './core/body.js';
import { envNames, interpolate, listEnvironments, loadEnvironment, Variables } from './core/environment.js';
import { buildFormData, formFiles, resolveForm } from './core/form.js';
import { hasNoBody, runRequests, RunItem, withoutContentType } from './core/runner.js';
import { parsePostman } from './core/postman.js';
import { literalSecrets } from './core/secrets.js';
import { writePrivateFile } from './core/files.js';
import { Collection } from './core/types.js';
import { CollectionStore, DEFAULT_DATA_DIR, slugify } from './core/collections.js';
import path from 'node:path';
import chalk from 'chalk';

export interface RequestCommandOptions {
  header?: string[];
  data?: string;
  verbose?: boolean;
  output?: string;
  redact?: boolean;
  timeout?: string | number;
  raw?: boolean;
  fail?: boolean;
  dir?: string;
  maxBody?: string | number;
  form?: string[];
  env?: string;
}

export interface CommandIO {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Writes bytes unchanged (`--raw` into a file or pipe). */
  writeBytes?: (bytes: Uint8Array) => void;
  readStdin: () => Promise<string>;
  fetch?: typeof fetch;
  /** True when stdout is a terminal: `--raw` output then has its control characters escaped. */
  isTTY?: boolean;
}

const defaultIO: CommandIO = {
  stdout: (t) => process.stdout.write(t + '\n'),
  stderr: (t) => process.stderr.write(t + '\n'),
  writeBytes: (bytes) => process.stdout.write(bytes),
  readStdin: async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString('utf8');
  },
  isTTY: process.stdout.isTTY === true,
};

/** `-d @file` reads a file, `-d @-` reads stdin, anything else is used as-is. */
async function resolveData(data: string | undefined, io: CommandIO): Promise<string | undefined> {
  if (data === undefined) return undefined;
  if (data === '@-') return io.readStdin();
  if (data.startsWith('@') && data.length > 1) return fs.readFile(data.slice(1), 'utf8');
  return data;
}

function looksLikeJson(text: string): boolean {
  try {
    const parsed = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object';
  } catch {
    return false;
  }
}

/**
 * Implements `api-debugger <method> <url>`. Returns the process exit code:
 * 0 on success, 1 on network/usage errors, 22 for HTTP >= 400 with `--fail`
 * (the same code curl uses).
 */
export async function runRequestCommand(
  method: string,
  rawUrl: string,
  opts: RequestCommandOptions,
  io: CommandIO = defaultIO
): Promise<number> {
  const redact = opts.redact !== false;
  let vars: Variables;
  try {
    vars = await loadEnvironment(opts.dir ?? DEFAULT_DATA_DIR, opts.env);
  } catch (err) {
    io.stderr(`error: ${(err as Error).message}`);
    return 1;
  }
  const fill = (s: string) => interpolate(s, vars);

  let headers: Record<string, string>;
  let body: string | undefined;
  let fromFile: string[] = [];
  let form: FormData | undefined;
  let uploads = false;
  try {
    if (opts.form?.length) {
      if (opts.data !== undefined) throw new Error('use either -d or -F, not both');
      if (hasNoBody(method.toUpperCase())) throw new Error(`${method.toUpperCase()} can't send a form`);
      const parts = resolveForm(opts.form, vars);
      uploads = formFiles(parts).length > 0;
      form = await buildFormData(parts);
    }
    headers = parseHeaderLines((opts.header ?? []).map(fill));
    const data = await resolveData(opts.data, io);
    // Placeholders in a file (-d @file / @-) are filled in too, but you didn't type them.
    if (data !== undefined && opts.data !== data) fromFile = envNames(data);
    body = data === undefined ? undefined : fill(data);
    if (form) headers = withoutContentType(headers);
  } catch (err) {
    io.stderr(`error: ${(err as Error).message}`);
    return 1;
  }

  let url = fill(rawUrl);
  if (!/^[a-z][a-z\d+\-.]*:\/\//i.test(url)) url = `http://${url}`;
  try {
    new URL(url);
  } catch {
    io.stderr(`error: invalid URL "${rawUrl}"`);
    return 1;
  }

  // Say so when environment variables go somewhere you didn't spell out: the
  // host comes from a {{variable}}, or the placeholders came from a file.
  const typed = envNames([rawUrl, ...(opts.header ?? []), opts.data && !opts.data.startsWith('@') ? opts.data : '', ...(opts.form ?? [])].join('\n'));
  const sent = [...new Set([...typed, ...fromFile])].filter((n) => process.env[n] !== undefined);
  const hostFromVariable = /^[^?#]*\{\{/.test(rawUrl.replace(/\{\{\s*\$env\.[^}]*\}\}/g, ''));
  if (sent.length && (fromFile.length || hostFromVariable)) {
    io.stderr(`note: sending environment variable${sent.length > 1 ? 's' : ''} ${sent.join(', ')} to ${new URL(url).origin}`);
  }

  const guarded = sent.length > 0 || uploads;
  const upperMethod = method.toUpperCase();
  if (body !== undefined && !Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) {
    headers['content-type'] = looksLikeJson(body) ? 'application/json' : 'text/plain;charset=UTF-8';
  }

  const timeout = opts.timeout === undefined ? undefined : Number(opts.timeout);
  if (timeout !== undefined && (!Number.isFinite(timeout) || timeout < 0)) {
    io.stderr(`error: invalid timeout "${opts.timeout}"`);
    return 1;
  }

  const maxBodyBytes = opts.maxBody === undefined ? undefined : Number(opts.maxBody);
  if (maxBodyBytes !== undefined && (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes <= 0)) {
    io.stderr(`error: invalid --max-body "${opts.maxBody}"`);
    return 1;
  }

  const { data, error, rawBody, tooLarge } = await executeRequest(url, {
    method: upperMethod,
    headers,
    body: form ?? body,
    timeout,
    fetch: io.fetch,
    maxBodyBytes,
    // As in the TUI: variables and files go to the host you named, not wherever it redirects.
    crossOriginRedirects: guarded ? 'stop' : 'follow',
  });

  const location = data.response.headers.location;
  if (guarded && location && data.response.status >= 300 && data.response.status < 400 && data.response.status !== 304) {
    io.stderr(`note: not following the redirect to another origin, because this request sends ${sent.length ? 'environment variables' : 'files'}`);
  }
  // Environment values are masked by value, whatever header or field they are in.
  const envValues = sent.map((n) => process.env[n] ?? '');
  const mask = (log: typeof data) => (redact ? redactValues(redactLog(log), envValues) : log);

  if (opts.raw) {
    if (error) {
      io.stderr(`error: ${sanitizeForTerminal(mask(data).error ?? error.message)}`);
    } else if (tooLarge) {
      io.stderr('error: the response body is larger than --max-body allows');
      return 1;
    } else {
      // On a terminal: readable. In a pipe or file: the exact bytes.
      if (io.isTTY) io.stdout(sanitizeForTerminal(formatBody(data.response.body)));
      else if (io.writeBytes) io.writeBytes(rawBody ?? new Uint8Array());
      else io.stdout(Buffer.from(rawBody ?? []).toString('utf8'));
    }
  } else {
    io.stdout(formatLog(mask(data), { verbose: opts.verbose ?? false, redact: false }));
  }

  if (opts.output) {
    try {
      await exportToJson(mask(data), opts.output);
    } catch (err) {
      io.stderr(`error: could not write ${opts.output}: ${(err as Error).message}`);
      return 1;
    }
  }

  if (error) return 1;
  if (opts.fail && data.response.status >= 400) return 22;
  return 0;
}

export interface RunCommandOptions {
  env?: string;
  dir?: string;
  allowEnv?: string[];
  allowUpload?: boolean;
  bail?: boolean;
  timeout?: string | number;
  output?: string;
  redact?: boolean;
}

/** Finds what `run <target>` means: a collection, or `collection/request`, by id or name. */
function findRequests(collections: Collection[], target: string): RunItem[] {
  const same = (item: { id: string; name: string }, text: string) =>
    item.id === text || item.name.toLowerCase() === text.toLowerCase();
  const whole = collections.filter((c) => same(c, target));
  const items = (list: Collection[]) => list.flatMap((collection) => collection.requests.map((request) => ({ collection, request })));
  if (whole.length > 1) throw new Error(`several collections are called "${target}". Use an id: ${whole.map((c) => c.id).join(', ')}`);
  if (whole.length) return items(whole);

  // Names can contain slashes, so try every split.
  const found = items(collections).filter(({ collection, request }) => {
    for (let at = target.indexOf('/'); at !== -1; at = target.indexOf('/', at + 1)) {
      if (same(collection, target.slice(0, at)) && same(request, target.slice(at + 1))) return true;
    }
    return false;
  });
  if (found.length > 1) {
    throw new Error(`several requests match "${target}". Use an id: ${found.map((f) => `${f.collection.id}/${f.request.id}`).join(', ')}`);
  }
  if (!found.length) {
    const names = collections.map((c) => c.id).join(', ');
    throw new Error(`no collection or request "${target}". ${names ? `Collections: ${names}` : 'There are no collections yet'}`);
  }
  return found;
}

/**
 * Implements `api-debugger run <target>`. Returns 0 when every request
 * passed, otherwise 1.
 */
export async function runCollectionCommand(target: string, opts: RunCommandOptions, io: CommandIO = defaultIO): Promise<number> {
  const clean = sanitizeForTerminal;
  const redact = opts.redact !== false;
  const dir = opts.dir ?? DEFAULT_DATA_DIR;
  try {
    const timeout = opts.timeout === undefined ? undefined : Number(opts.timeout);
    if (timeout !== undefined && (!Number.isFinite(timeout) || timeout < 0)) throw new Error(`invalid timeout "${opts.timeout}"`);
    const vars = await loadEnvironment(dir, opts.env);
    const store = new CollectionStore(dir);
    const items = findRequests(await store.list(), target);
    if (!items.length) throw new Error(`"${target}" has no requests`);

    const start = performance.now();
    io.stdout(chalk.bold(clean(items[0].collection.name)) + (opts.env ? chalk.dim(` (${opts.env})`) : ''));
    const results = await runRequests(items, {
      vars,
      allowEnv: opts.allowEnv?.flatMap((names) => names.split(',')).map((name) => name.trim()),
      allowUpload: opts.allowUpload,
      bail: opts.bail,
      timeout,
      fetch: io.fetch,
      onResult: async (result) => {
        const { request, log, ok } = result;
        const details = log && !log.error ? chalk.dim(`  ${log.response.status}  ${log.duration}ms`) : '';
        io.stdout(`  ${ok ? chalk.green('✓') : chalk.red('✗')} ${clean(request.method)} ${clean(request.name)}${details}`);
        if (result.error) io.stdout(chalk.red(`      ${clean(result.error)}`));
        for (const check of result.checks) {
          if (!check.ok) io.stdout(chalk.red(`      ${clean(check.check)}: ${clean(check.message ?? 'failed')}`));
        }
        if (opts.output && log) await exportToJson(redact ? redactValues(redactLog(log), result.secretValues) : log, opts.output);
      },
    });
    const failed = results.filter((r) => !r.ok).length;
    const skipped = items.length - results.length;
    const summary = [`${results.length - failed} passed`, failed && `${failed} failed`, skipped && `${skipped} not run`].filter(Boolean).join(', ');
    io.stdout((failed ? chalk.red : chalk.green)(`${summary} (${Math.round(performance.now() - start)}ms)`));
    return failed ? 1 : 0;
  } catch (err) {
    io.stderr(`error: ${clean((err as Error).message)}`);
    return 1;
  }
}

/** Implements `api-debugger import <file>` for Postman collections and environments. */
export async function runImportCommand(file: string, opts: { dir?: string }, io: CommandIO = defaultIO): Promise<number> {
  const clean = sanitizeForTerminal;
  const dir = opts.dir ?? DEFAULT_DATA_DIR;
  try {
    const { kind, name, requests, variables, notes } = parsePostman(file === '-' ? await io.readStdin() : await fs.readFile(file, 'utf8'));
    const count = Object.keys(variables).length;

    if (kind === 'environment') {
      const id = slugify(name);
      if ((await listEnvironments(dir)).includes(id)) {
        throw new Error(`the environment "${id}" already exists. Rename or delete ${path.join(dir, 'environments', `${id}.json`)} first`);
      }
      await writePrivateFile(path.join(dir, 'environments', `${id}.json`), JSON.stringify(variables, null, 2) + '\n');
      io.stdout(`Imported the environment "${clean(name)}" with ${count} variable(s). Use it with --env ${id}`);
    } else {
      const store = new CollectionStore(dir);
      const collection = await store.create(name);
      await store.save({ ...collection, requests });
      io.stdout(`Imported ${requests.length} request(s) into ${path.join(store.dir, `${collection.id}.json`)}`);
      if (count) await addVariables(dir, variables, notes);
      const secrets = requests.filter((r) => literalSecrets(r).length).map((r) => r.name);
      if (secrets.length) {
        notes.push(`these requests hold secrets as plain text, use {{$env.NAME}} instead: ${secrets.slice(0, 5).join(', ')}${secrets.length > 5 ? ` and ${secrets.length - 5} more` : ''}`);
      }
    }
    for (const note of notes) io.stderr(`note: ${clean(note)}`);
    return 0;
  } catch (err) {
    io.stderr(`error: ${clean((err as Error).message)}`);
    return 1;
  }
}

/** Adds a collection's variables to environment.json without changing the ones already there. */
async function addVariables(dir: string, variables: Variables, notes: string[]): Promise<void> {
  const file = path.join(dir, 'environment.json');
  let current: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new SyntaxError();
    current = parsed as Record<string, unknown>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      notes.push(`${file} can't be read, so the collection's variables were not added: ${Object.keys(variables).join(', ')}`);
      return;
    }
  }
  const kept = Object.keys(variables).filter((k) => Object.hasOwn(current, k) && String(current[k]) !== variables[k]);
  if (kept.length) notes.push(`already in ${file}, left as they are: ${kept.join(', ')}`);
  await writePrivateFile(file, JSON.stringify({ ...variables, ...current }, null, 2) + '\n');
}
