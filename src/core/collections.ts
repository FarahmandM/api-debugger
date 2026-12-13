import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Collection, SavedRequest } from './types.js';

export const DEFAULT_DATA_DIR = '.api-debugger';

/** Turns a display name into a file-safe id. */
export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'collection';
}

export function newRequestId(): string {
  return randomUUID().slice(0, 8);
}

function sanitizeRequest(raw: Partial<SavedRequest>): SavedRequest {
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : newRequestId(),
    name: typeof raw.name === 'string' && raw.name ? raw.name : 'Untitled',
    method: typeof raw.method === 'string' && raw.method ? raw.method.toUpperCase() : 'GET',
    url: typeof raw.url === 'string' ? raw.url : '',
    headers:
      raw.headers && typeof raw.headers === 'object' && !Array.isArray(raw.headers)
        ? Object.fromEntries(Object.entries(raw.headers).map(([k, v]) => [k, String(v)]))
        : {},
    ...(raw.body !== undefined && raw.body !== ''
      ? { body: typeof raw.body === 'string' ? raw.body : JSON.stringify(raw.body, null, 2) }
      : {}),
  };
}

/**
 * Stores collections as plain, diff-friendly JSON files:
 * `<dataDir>/collections/<collection-id>.json`.
 */
export class CollectionStore {
  readonly dir: string;

  constructor(dataDir: string = DEFAULT_DATA_DIR) {
    this.dir = path.join(dataDir, 'collections');
  }

  private file(id: string): string {
    return path.join(this.dir, `${id}.json`);
  }

  async list(): Promise<Collection[]> {
    let names: string[];
    try {
      names = await fs.readdir(this.dir);
    } catch {
      return [];
    }
    const collections: Collection[] = [];
    const ids = names
      .filter((n) => n.endsWith('.json'))
      .map((n) => n.slice(0, -'.json'.length))
      .sort((a, b) => a.localeCompare(b));
    for (const id of ids) {
      try {
        const raw = JSON.parse(await fs.readFile(this.file(id), 'utf-8'));
        collections.push({
          id,
          name: typeof raw.name === 'string' && raw.name ? raw.name : id,
          requests: Array.isArray(raw.requests) ? raw.requests.map(sanitizeRequest) : [],
        });
      } catch {
        // Skip unreadable files rather than refusing to start.
      }
    }
    return collections;
  }

  async save(collection: Collection): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    const { id, ...content } = collection;
    const tmp = `${this.file(id)}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(content, null, 2) + '\n');
    await fs.rename(tmp, this.file(id));
  }

  async remove(id: string): Promise<void> {
    await fs.rm(this.file(id), { force: true });
  }

  /** Creates a collection with a unique id derived from its name. */
  async create(name: string): Promise<Collection> {
    const existing = new Set((await this.list()).map((c) => c.id));
    const base = slugify(name);
    let id = base;
    for (let i = 2; existing.has(id); i++) id = `${base}-${i}`;
    const collection: Collection = { id, name, requests: [] };
    await this.save(collection);
    return collection;
  }
}
