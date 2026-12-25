import fs from 'node:fs/promises';
import { executeRequest } from './core/fetcher.js';
import { sanitizeForTerminal } from './core/sanitize.js';
import { parseHeaderLines } from './core/headers.js';
import { formatLog } from './core/logger.js';
import { exportToJson } from './core/history.js';
import { redactLog, redactValues } from './core/redactor.js';
import { formatBody } from './core/body.js';
import { envNames, interpolate, loadEnvironment } from './core/environment.js';
import { DEFAULT_DATA_DIR } from './core/collections.js';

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
  const vars = await loadEnvironment(opts.dir ?? DEFAULT_DATA_DIR);
  const fill = (s: string) => interpolate(s, vars);

  let headers: Record<string, string>;
  let body: string | undefined;
  let fromFile: string[] = [];
  try {
    headers = parseHeaderLines((opts.header ?? []).map(fill));
    const data = await resolveData(opts.data, io);
    // Placeholders in a file (-d @file / @-) are filled in too, but you didn't type them.
    if (data !== undefined && opts.data !== data) fromFile = envNames(data);
    body = data === undefined ? undefined : fill(data);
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
  const typed = envNames([rawUrl, ...(opts.header ?? []), opts.data && !opts.data.startsWith('@') ? opts.data : ''].join('\n'));
  const sent = [...new Set([...typed, ...fromFile])].filter((n) => process.env[n] !== undefined);
  const hostFromVariable = /^[^?#]*\{\{/.test(rawUrl.replace(/\{\{\s*\$env\.[^}]*\}\}/g, ''));
  if (sent.length && (fromFile.length || hostFromVariable)) {
    io.stderr(`note: sending environment variable${sent.length > 1 ? 's' : ''} ${sent.join(', ')} to ${new URL(url).origin}`);
  }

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
    body,
    timeout,
    fetch: io.fetch,
    maxBodyBytes,
    // As in the TUI: environment variables go to the host you named, not wherever it redirects.
    crossOriginRedirects: sent.length ? 'stop' : 'follow',
  });

  const location = data.response.headers.location;
  if (sent.length && location && data.response.status >= 300 && data.response.status < 400 && data.response.status !== 304) {
    io.stderr(`note: not following the redirect to another origin, because this request sends environment variables`);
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
