import fs from 'node:fs/promises';
import path from 'node:path';
import { LogData } from './types.js';
import { readDataFile, writePrivateFile } from './files.js';
import { parseJson } from './body.js';

// Writes to the same file are chained so concurrent requests never
// read-modify-write over each other.
const queues = new Map<string, Promise<unknown>>();

function enqueue<T>(filepath: string, task: () => Promise<T>): Promise<T> {
  const key = path.resolve(filepath);
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.then(task, task);
  const settled = next.catch(() => undefined);
  queues.set(key, settled);
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  return next;
}

/** Reads a log file for appending. Refuses files that aren't one, so they are never overwritten. */
async function readArray(filepath: string): Promise<LogData[]> {
  let text: string;
  try {
    text = await readDataFile(filepath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  if (!text.trim()) return [];
  let parsed: unknown;
  try {
    parsed = parseJson(text);
  } catch {
    /* reported below */
  }
  if (!Array.isArray(parsed)) throw new Error(`${filepath} is not a JSON log file (an array), so it was left unchanged`);
  return parsed;
}

const writeAtomic = writePrivateFile;

/**
 * Appends a debug log to a JSON array file on disk, creating it if needed.
 * Used by the CLI (`-o log.json`), the middleware (`exportJson`) and the TUI.
 * Rejects when the file exists but isn't such a file, instead of replacing it.
 * When `maxEntries` is given, only the newest entries are kept. The file is
 * written atomically and readable by its owner only.
 */
export function exportToJson(data: LogData, filepath: string, maxEntries?: number): Promise<void> {
  return enqueue(filepath, async () => {
    const existing = await readArray(filepath);
    existing.push(data);
    const trimmed = maxEntries && existing.length > maxEntries ? existing.slice(-maxEntries) : existing;
    await writeAtomic(filepath, JSON.stringify(trimmed, null, 2));
  });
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

/** Overwrites a log file with the given entries. */
export function saveHistory(entries: LogData[], filepath: string): Promise<void> {
  return enqueue(filepath, () => writeAtomic(filepath, JSON.stringify(entries, null, 2)));
}
