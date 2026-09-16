import fs from 'fs/promises';
import path from 'path';
import { LogData } from './types.js';

/**
 * Appends a debug log to a JSON file on disk.
 * Used by the CLI (e.g., `api-debugger get url -o log.json`) 
 * and the Middleware integrations.
 */
export async function exportToJson(data: LogData, filepath: string): Promise<void> {
  // Ensure the directory exists
  const dir = path.dirname(filepath);
  await fs.mkdir(dir, { recursive: true });

  let existing: LogData[] = [];
  
  try {
    const content = await fs.readFile(filepath, 'utf-8');
    const parsed = JSON.parse(content);
    if (Array.isArray(parsed)) {
      existing = parsed;
    }
  } catch {
    // File doesn't exist or is invalid JSON, start fresh
    existing = [];
  }
  
  existing.push(data);
  await fs.writeFile(filepath, JSON.stringify(existing, null, 2));
}

/**
 * Loads history from a JSON file.
 * Used by the TUI to populate the History pane on startup.
 */
export async function loadHistory(filepath: string): Promise<LogData[]> {
  try {
    const content = await fs.readFile(filepath, 'utf-8');
    const parsed = JSON.parse(content);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}