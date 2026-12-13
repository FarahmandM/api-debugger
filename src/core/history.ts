import fs from 'node:fs/promises';
import path from 'node:path';
import { LogData } from './types.js';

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

async function readArray(filepath: string): Promise<LogData[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(filepath, 'utf-8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeAtomic(filepath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filepath), { recursive: true });
  const tmp = `${filepath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, content);
  await fs.rename(tmp, filepath);
}

/**
 * Appends a debug log to a JSON array file on disk, creating it if needed.
 * Used by the CLI (`-o log.json`), the middleware (`exportJson`) and the TUI.
 * When `maxEntries` is given, only the newest entries are kept.
 */
export function exportToJson(data: LogData, filepath: string, maxEntries?: number): Promise<void> {
  return enqueue(filepath, async () => {
    const existing = await readArray(filepath);
    existing.push(data);
    const trimmed = maxEntries && existing.length > maxEntries ? existing.slice(-maxEntries) : existing;
    await writeAtomic(filepath, JSON.stringify(trimmed, null, 2));
  });
}

/** Loads a JSON log file written by exportToJson. Missing or invalid files give `[]`. */
export function loadHistory(filepath: string): Promise<LogData[]> {
  return enqueue(filepath, () => readArray(filepath));
}

/** Overwrites a log file with the given entries. */
export function saveHistory(entries: LogData[], filepath: string): Promise<void> {
  return enqueue(filepath, () => writeAtomic(filepath, JSON.stringify(entries, null, 2)));
}
