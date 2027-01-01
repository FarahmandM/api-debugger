import fs from 'node:fs/promises';
import { executeRequest } from './core/fetcher.js';
import { oneLine, safeLines, sanitizeForTerminal } from './core/sanitize.js';
import { parseHeaderLines } from './core/headers.js';
import { formatLog } from './core/logger.js';
import { exportToJson, readLogFile } from './core/history.js';
import { containsRedacted, redactLog, redactUrl, redactValues } from './core/redactor.js';
import { formatBody } from './core/body.js';
import { envNames, interpolate, listEnvironments, loadEnvironment, missingVariables, Variables } from './core/environment.js';
import { buildFormData, formFiles, resolveForm } from './core/form.js';
import { hasNoBody, runRequests, RunItem, withoutContentType } from './core/runner.js';
import { parsePostman, PostmanImport } from './core/postman.js';
import { isOpenApi, readOpenApi } from './core/openapi.js';
import { hasLiteralAuth } from './core/auth.js';
import { inTreeOrder, isInFolder, normalizeFolder } from './core/folders.js';
import { literalSecrets } from './core/secrets.js';
import { NotRun, toJUnit } from './core/junit.js';
import { loadDataRows } from './core/data.js';
import { isHar, readHar, toHar } from './core/har.js';
import { diffLogs, formatDiffEntry, pairLogs } from './core/diff.js';
import { certificateHint, loadTlsFetch, TlsFiles } from './core/tls.js';
import { PRIVATE_FILE_MODE, writePrivateFile } from './core/files.js';
import { Collection, LogData, SavedRequest } from './core/types.js';
import { CollectionStore, findDataDir, shortPath, slugify } from './core/collections.js';
import path from 'node:path';
import chalk from 'chalk';

export interface RequestCommandOptions extends TlsFiles {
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
    vars = await loadEnvironment(opts.dir ?? findDataDir(), opts.env);
  } catch (err) {
    io.stderr(`error: ${safeLines((err as Error).message)}`);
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
    io.stderr(`error: ${safeLines((err as Error).message)}`);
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

  let tlsFetch: typeof fetch | undefined;
  try {
    // Here the host is the one you typed, unless it comes from a variable.
    const certHost = opts.cert && !opts.certHost?.length && !hostFromVariable && url.startsWith('https:') ? [new URL(url).origin] : opts.certHost;
    tlsFetch = await loadTlsFetch({ ...opts, certHost });
  } catch (err) {
    io.stderr(`error: ${oneLine((err as Error).message)}`);
    return 1;
  }

  const { data, error, rawBody, tooLarge } = await executeRequest(url, {
    method: upperMethod,
    headers,
    body: form ?? body,
    timeout,
    fetch: tlsFetch ?? io.fetch,
    maxBodyBytes,
    // As in the TUI: variables and files go to the host you named, not wherever it redirects.
    crossOriginRedirects: guarded ? 'stop' : 'follow',
  });

  const hint = error && certificateHint(error.message);
  if (hint) io.stderr(`note: ${hint}`);
  const location = data.response.headers.location;
  if (guarded && location && data.response.status >= 300 && data.response.status < 400 && data.response.status !== 304) {
    io.stderr(`note: not following the redirect to another origin, because this request sends ${sent.length ? 'environment variables' : 'files'}`);
  }
  // Environment values are masked by value, whatever header or field they are in.
  const envValues = sent.map((n) => process.env[n] ?? '');
  const mask = (log: typeof data) => (redact ? redactValues(redactLog(log), envValues) : log);

  if (opts.raw) {
    if (error) {
      io.stderr(`error: ${safeLines(mask(data).error ?? error.message)}`);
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

export interface RunCommandOptions extends TlsFiles {
  env?: string;
  dir?: string;
  allowEnv?: string[];
  allowUpload?: boolean;
  bail?: boolean;
  timeout?: string | number;
  output?: string;
  redact?: boolean;
  cookies?: boolean;
  junit?: string;
  data?: string;
  retry?: string | number;
}

const fullName = (request: SavedRequest) => [...(request.folder?.split('/') ?? []), request.name].join(' / ');

/** Finds what `run <target>` means: a collection, `collection/folder` or `collection/request`, by id or name. */
function findRequests(collections: Collection[], target: string, dir: string): RunItem[] {
  const same = (item: { id: string; name: string }, text: string) =>
    item.id === text || item.name.toLowerCase() === text.toLowerCase();
  const whole = collections.filter((c) => same(c, target));
  const items = (list: Collection[]) => list.flatMap((collection) => inTreeOrder(collection.requests).map((request) => ({ collection, request })));
  if (whole.length > 1) throw new Error(`several collections are called "${target}". Use an id: ${whole.map((c) => c.id).join(', ')}`);
  if (whole.length) return items(whole);

  // Names can contain slashes, so try every split.
  const found = items(collections).filter(({ collection, request }) => {
    for (let at = target.indexOf('/'); at !== -1; at = target.indexOf('/', at + 1)) {
      const rest = target.slice(at + 1);
      if (!same(collection, target.slice(0, at))) continue;
      if (same(request, rest) || `${request.folder}/${request.name}`.toLowerCase() === rest.toLowerCase()) return true;
    }
    return false;
  });
  if (!found.length) {
    const inFolder = items(collections).filter(({ collection, request }) => {
      for (let at = target.indexOf('/'); at !== -1; at = target.indexOf('/', at + 1)) {
        const folder = normalizeFolder(target.slice(at + 1)).toLowerCase();
        if (folder && same(collection, target.slice(0, at)) && isInFolder({ ...request, folder: request.folder?.toLowerCase() }, folder)) return true;
      }
      return false;
    });
    if (inFolder.length) return inFolder;
  }
  if (found.length > 1) {
    throw new Error(`several requests match "${target}". Use an id: ${found.map((f) => `${f.collection.id}/${f.request.id}`).join(', ')}`);
  }
  if (!found.length) {
    const names = collections.map((c) => c.id).join(', ');
    throw new Error(`no collection, folder or request "${target}". ${names ? `Collections in ${shortPath(dir)}: ${names}` : `There are no collections in ${shortPath(dir)}`}`);
  }
  return found;
}

/**
 * Implements `api-debugger run <target>`. Returns 0 when every request
 * passed, otherwise 1.
 */
export async function runCollectionCommand(target: string, opts: RunCommandOptions, io: CommandIO = defaultIO): Promise<number> {
  const redact = opts.redact !== false;
  const dir = opts.dir ?? findDataDir();
  try {
    const timeout = opts.timeout === undefined ? undefined : Number(opts.timeout);
    if (timeout !== undefined && (!Number.isFinite(timeout) || timeout < 0)) throw new Error(`invalid timeout "${opts.timeout}"`);
    const retry = opts.retry === undefined ? undefined : Number(opts.retry);
    if (retry !== undefined && (!Number.isSafeInteger(retry) || retry < 0 || retry > 100)) throw new Error(`invalid --retry "${opts.retry}". Use a number up to 100`);
    const vars = await loadEnvironment(dir, opts.env);
    const data = opts.data === undefined ? undefined : await loadDataRows(opts.data);
    const unusable = Object.keys(data?.[0] ?? {}).filter((name) => !/^[\w.-]+$/.test(name));
    if (unusable.length) io.stderr(oneLine(`note: these columns can't be used as {{variables}}, because of the characters in their names: ${unusable.join(', ')}`));
    const tlsFetch = await loadTlsFetch(opts);
    const store = new CollectionStore(dir);
    const items = findRequests(await store.list(), target, dir);
    if (!items.length) throw new Error(`"${target}" has no requests`);

    const start = performance.now();
    io.stdout(chalk.bold(oneLine(items[0].collection.name)) + (opts.env ? chalk.dim(` (${opts.env})`) : ''));
    const hints = new Set<string>();
    const results = await runRequests(items, {
      vars,
      data,
      retry,
      keepLogs: false,
      allowEnv: opts.allowEnv?.flatMap((names) => names.split(',')),
      allowUpload: opts.allowUpload,
      bail: opts.bail,
      cookies: opts.cookies === false ? false : undefined,
      timeout,
      fetch: tlsFetch ?? io.fetch,
      onResult: async (result) => {
        if (result.row && (result.request.id === items[0].request.id && result.collection.id === items[0].collection.id)) io.stdout(chalk.dim(`Row ${result.row} of ${data!.length}`));
        const { request, log, ok } = result;
        const details = log && !log.error ? chalk.dim(`  ${log.response.status}  ${log.duration}ms${result.attempts > 1 ? `  ${result.attempts} tries` : ''}`) : '';
        io.stdout(`  ${ok ? chalk.green('✓') : chalk.red('✗')} ${oneLine(request.method)} ${oneLine(fullName(request))}${details}`);
        if (result.error) io.stdout(chalk.red(`      ${oneLine(result.error)}`));
        const hint = result.error && certificateHint(result.error);
        if (hint) hints.add(hint);
        for (const check of result.checks) {
          if (!check.ok) io.stdout(chalk.red(`      ${oneLine(`${check.check}: ${check.message ?? 'failed'}`)}`));
        }
        if (opts.output && log) await exportToJson(redact ? redactValues(redactLog(log), result.secretValues) : log, opts.output);
      },
    });
    const failed = results.filter((r) => !r.ok).length;
    for (const hint of hints) io.stderr(`note: ${hint}`);
    const notRun: NotRun[] = (data ?? [undefined]).flatMap((row, i) => items.map((item) => ({ ...item, ...(row ? { row: i + 1 } : {}) }))).slice(results.length);
    const skipped = notRun.length;
    if (opts.junit) {
      // Readable by others, unlike logs: the CI system often runs as another user.
      await fs.mkdir(path.dirname(opts.junit), { recursive: true });
      await writePrivateFile(opts.junit, toJUnit(results, notRun), 0o644);
    }
    const summary = [`${results.length - failed} passed`, failed && `${failed} failed`, skipped && `${skipped} not run`].filter(Boolean).join(', ');
    io.stdout((failed ? chalk.red : chalk.green)(`${summary} (${Math.round(performance.now() - start)}ms)`));
    return failed ? 1 : 0;
  } catch (err) {
    io.stderr(`error: ${safeLines((err as Error).message)}`);
    return 1;
  }
}

/**
 * Implements `api-debugger diff <before> <after>` for log files. Like `diff`,
 * returns 0 when nothing differs, 1 when something does, and 2 on errors.
 */
export async function runDiffCommand(beforeFile: string, afterFile: string, opts: { headers?: boolean; ignore?: string[]; redact?: boolean }, io: CommandIO = defaultIO): Promise<number> {
  try {
    const mask = (logs: LogData[]) => (opts.redact === false ? logs : logs.map((log) => redactLog(log)));
    const [before, after] = (await Promise.all([readLogFile(beforeFile), readLogFile(afterFile)])).map(mask);
    let different = 0;
    let masked = false;
    const pairs = pairLogs(before, after);
    for (const pair of pairs) {
      const { request } = (pair.after ?? pair.before)!;
      const title = `${request.method} ${opts.redact === false ? request.url : redactUrl(request.url)}`;
      if (!pair.before || !pair.after) {
        different++;
        io.stdout(`${chalk.yellow('≠')} ${oneLine(title)}  ${chalk.dim(`only in ${oneLine(pair.before ? beforeFile : afterFile)}`)}`);
        continue;
      }
      const entries = diffLogs(pair.before, pair.after, { headers: opts.headers, ignore: opts.ignore });
      masked ||= [pair.before, pair.after].some((log) => containsRedacted(opts.headers ? log.response : log.response.body));
      if (entries.length) different++;
      io.stdout(`${entries.length ? chalk.yellow('≠') : chalk.green('=')} ${oneLine(title)}`);
      for (const entry of entries) io.stdout(`    ${(entry.kind === 'added' ? chalk.green : entry.kind === 'removed' ? chalk.red : chalk.yellow)(oneLine(formatDiffEntry(entry)))}`);
    }
    io.stdout(different ? `${different} of ${pairs.length} different` : `${pairs.length} compared, no differences`);
    if (masked) io.stderr("note: masked values can't be compared, so a difference between them isn't shown");
    return different ? 1 : 0;
  } catch (err) {
    io.stderr(`error: ${oneLine((err as Error).message)}`);
    return 2;
  }
}

/** Implements `api-debugger export <file.har>`: the TUI's history, or a log file, as a HAR. */
export async function runExportCommand(file: string, opts: { from?: string; dir?: string; redact?: boolean }, io: CommandIO = defaultIO): Promise<number> {
  try {
    if (!/\.har$/i.test(file)) throw new Error('the file name must end with .har');
    const from = opts.from ?? path.join(opts.dir ?? findDataDir(), 'history.json');
    const logs = await readLogFile(from);
    const text = JSON.stringify(toHar(opts.redact === false ? logs : logs.map((log) => redactLog(log))), null, 2);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text + '\n', { flag: 'wx', mode: PRIVATE_FILE_MODE }).catch((err: NodeJS.ErrnoException) => {
      throw err.code === 'EEXIST' ? new Error(`${file} already exists`) : err;
    });
    io.stdout(`Exported ${logs.length} request(s) to ${oneLine(file)}`);
    return 0;
  } catch (err) {
    io.stderr(`error: ${oneLine((err as Error).message)}`);
    return 1;
  }
}

/** Reads an OpenAPI description (JSON or YAML), a Postman export or a HAR file. */
async function parseImport(content: string, dir: string): Promise<PostmanImport> {
  let root: unknown;
  try {
    root = JSON.parse(content.replace(/^\ufeff/, ''));
  } catch (jsonError) {
    // Postman exports are always JSON, API descriptions often YAML.
    if (/^\s*[{[]/.test(content)) throw new Error(`This file is not valid JSON: ${(jsonError as Error).message}`);
    const { parse } = await import('yaml');
    try {
      // Looking for duplicate keys takes very long in large files.
      root = parse(content, { uniqueKeys: false });
    } catch (err) {
      throw new Error(`This file is not valid YAML: ${(err as Error).message.split('\n')[0]}`);
    }
  }
  if (isHar(root)) return { kind: 'collection', ...readHar(root) };
  if (!isOpenApi(root)) return parsePostman(JSON.stringify(root));

  // Another API may already use {{base}}: then this one gets its own.
  let result = readOpenApi(root);
  const existing = (await loadEnvironment(dir)).base;
  if (existing !== undefined && existing !== result.variables.base) {
    result = readOpenApi(root, `${slugify(result.name).replace(/-/g, '_')}_base`);
  }
  return { kind: 'collection', ...result };
}

/** Implements `api-debugger import <file>` for OpenAPI descriptions, HAR files, and Postman collections and environments. */
export async function runImportCommand(file: string, opts: { dir?: string }, io: CommandIO = defaultIO): Promise<number> {
  const dir = opts.dir ?? findDataDir();
  try {
    const { kind, name, auth, requests, variables, notes } = await parseImport(file === '-' ? await io.readStdin() : await fs.readFile(file, 'utf8'), dir);
    const count = Object.keys(variables).length;

    if (kind === 'environment') {
      const id = slugify(name);
      if ((await listEnvironments(dir)).some((e) => e.toLowerCase() === id)) {
        throw new Error(`the environment "${id}" already exists. Rename or delete ${path.join(dir, 'environments', `${id}.json`)} first`);
      }
      await writePrivateFile(path.join(dir, 'environments', `${id}.json`), JSON.stringify(variables, null, 2) + '\n');
      io.stdout(`Imported the environment "${oneLine(name)}" with ${count} variable(s). Use it with --env ${id}`);
    } else {
      const store = new CollectionStore(dir);
      const collection = await store.create(name);
      await store.save({ ...collection, ...(auth ? { auth } : {}), requests });
      io.stdout(`Imported ${requests.length} request(s) into ${path.join(store.dir, `${collection.id}.json`)}`);
      if (count) await addVariables(dir, variables, notes);
      const vars = await loadEnvironment(dir);
      const template = JSON.stringify([auth, requests.map(({ url, headers, auth: own, body, form }) => [url, headers, own, body, form])]);
      const unset = [...new Set(missingVariables(template))].filter((n) => !n.startsWith('$') && !Object.hasOwn(vars, n));
      if (unset.length) notes.push(`these variables have no value yet, add them to environment.json: ${unset.slice(0, 10).join(', ')}${unset.length > 10 ? ` and ${unset.length - 10} more` : ''}`);
      const secrets = requests.filter((r) => literalSecrets(r).length).map(fullName);
      if (auth && hasLiteralAuth(auth)) secrets.unshift("the collection's auth");
      if (secrets.length) {
        notes.push(`these hold secrets as plain text, use {{$env.NAME}} instead: ${secrets.slice(0, 5).join(', ')}${secrets.length > 5 ? ` and ${secrets.length - 5} more` : ''}`);
      }
    }
    for (const note of notes) io.stderr(`note: ${oneLine(note)}`);
    return 0;
  } catch (err) {
    io.stderr(`error: ${safeLines((err as Error).message)}`);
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
