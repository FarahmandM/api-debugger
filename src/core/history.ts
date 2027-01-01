import fs from 'node:fs/promises';
import path from 'node:path';
import { LogData } from './types.js';
import { readDataFile, writePrivateFile } from './files.js';
import { parseJson } from './body.js';
import { Har, isHar, toHar } from './har.js';

// Writes to the same file are chained so concurrent requests never
// read-modify-write over each other.
const queues = new Map<string, Promise<unknown>>();

/** Entries waiting to be appended to a file, all at once. */
const batches = new Map<string, { entries: { data: LogData; maxEntries?: number }[]; done: Promise<void> }>();

function enqueue<T>(filepath: string, task: () => Promise<T>): Promise<T> {
  const key = path.resolve(filepath);
  batches.delete(key); // what is appended from now on comes after this task
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.then(task, task);
  const settled = next.catch(() => undefined);
  queues.set(key, settled);
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  return next;
}

/** Reads a file for appending: its JSON, or undefined when it's missing or empty. */
async function readJson(filepath: string, expected: string): Promise<unknown> {
  let text: string;
  try {
    text = await readDataFile(filepath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  if (!text.trim()) return undefined;
  try {
    return parseJson(text);
  } catch {
    throw new Error(`${filepath} is not ${expected}, so it was left unchanged`);
  }
}

/** Reads a log file for appending. Refuses files that aren't one, so they are never overwritten. */
async function readArray(filepath: string): Promise<LogData[]> {
  const parsed = (await readJson(filepath, 'a JSON log file (an array)')) ?? [];
  if (!Array.isArray(parsed)) throw new Error(`${filepath} is not a JSON log file (an array), so it was left unchanged`);
  return parsed;
}

const isHarFile = (filepath: string) => /\.har$/i.test(filepath);

async function readHarFile(filepath: string): Promise<Har> {
  const parsed = (await readJson(filepath, 'a HAR file')) ?? toHar([]);
  if (!isHar(parsed)) throw new Error(`${filepath} is not a HAR file, so it was left unchanged`);
  return parsed;
}

const writeAtomic = writePrivateFile;

function isSerializable(value: unknown): boolean {
  try {
    JSON.stringify(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Appends a debug log to a JSON array file on disk, creating it if needed.
 * Used by the CLI (`-o log.json`), the middleware (`exportJson`) and the TUI.
 * With a name ending in `.har`, it is written as an HTTP Archive instead.
 * Rejects when the file exists but isn't such a file, instead of replacing it.
 * When `maxEntries` is given, only the newest entries are kept. The file is
 * written atomically and readable by its owner only.
 */
export function exportToJson(data: LogData, filepath: string, maxEntries?: number): Promise<void> {
  const key = path.resolve(filepath);
  // The whole file is written again each time. On a busy server, entries that
  // arrive meanwhile are written together, or they would pile up in memory.
  const waiting = batches.get(key);
  if (waiting) {
    waiting.entries.push({ data, maxEntries });
    return waiting.done;
  }
  const entries = [{ data, maxEntries }];
  const done = enqueue(filepath, async () => {
    if (batches.get(key)?.entries === entries) batches.delete(key);
    const har = isHarFile(filepath) ? await readHarFile(filepath) : undefined;
    let all: unknown[] = har ? har.log.entries : await readArray(filepath);
    for (const entry of entries) {
      all.push(har ? toHar([entry.data]).log.entries[0] : entry.data);
      if (entry.maxEntries && all.length > entry.maxEntries * 2) all = all.slice(-entry.maxEntries);
    }
    const max = entries[entries.length - 1].maxEntries;
    if (max && all.length > max) all = all.slice(-max);
    const write = (list: unknown[]) => {
      if (har) har.log.entries = list as Har['log']['entries'];
      return writeAtomic(filepath, JSON.stringify(har ?? list, null, 2));
    };
    try {
      await write(all);
    } catch (err) {
      // One entry that can't be written as JSON must not take the others with it.
      const good = all.filter(isSerializable);
      if (good.length < all.length) await write(good);
      throw err;
    }
  });
  batches.set(key, { entries, done });
  return done;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Has the parts of a log entry that readers rely on (the file may have been edited by hand). */
const isLogEntry = (v: unknown): v is LogData =>
  isRecord(v) &&
  isRecord(v.request) && typeof v.request.url === 'string' && typeof v.request.method === 'string' && isRecord(v.request.headers) &&
  isRecord(v.response) && typeof v.response.status === 'number' && isRecord(v.response.headers);

/** Loads a JSON log file written by exportToJson. Missing or invalid files give `[]`; invalid entries are skipped. */
export function loadHistory(filepath: string): Promise<LogData[]> {
  return enqueue(filepath, async () => (await readArray(filepath).catch(() => [])).filter(isLogEntry));
}

/** Like loadHistory, but throws when the file is missing or isn't a log file. */
export function readLogFile(filepath: string): Promise<LogData[]> {
  return enqueue(filepath, async () => {
    const parsed = await readJson(filepath, 'a JSON log file').catch(() => undefined);
    if (parsed === undefined) throw new Error(`can't read ${filepath}: it's missing or not a JSON log file`);
    const entries = Array.isArray(parsed) ? parsed.filter(isLogEntry) : [];
    if (!entries.length) throw new Error(`${filepath} has no log entries. Write one with -o log.json`);
    return entries;
  });
}

/** Overwrites a log file with the given entries. */
export function saveHistory(entries: LogData[], filepath: string): Promise<void> {
  return enqueue(filepath, () => writeAtomic(filepath, JSON.stringify(entries, null, 2)));
}
