import fs from 'node:fs/promises';
import { statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Collection, SavedRequest } from './types.js';
import { readDataFile, writePrivateFile } from './files.js';
import { normalizeFolder } from './folders.js';

export const DEFAULT_DATA_DIR = '.api-debugger';

/**
 * Where the commands keep their data without `--dir`: `.api-debugger` in the
 * current folder if there is one (a project's own collections), otherwise in
 * the home folder. Folders further up aren't searched: in a place like /tmp,
 * someone else could have put one there. For the same reason, another user's
 * folder isn't used when the current folder is such a place.
 */
export function findDataDir(): string {
  const own = statSync(DEFAULT_DATA_DIR, { throwIfNoEntry: false });
  if (own?.isDirectory()) {
    // The sticky bit marks folders that everyone may write to. Windows has neither.
    const shared = process.getuid && (statSync('.').mode & 0o1002) === 0o1002;
    if (!shared || own.uid === process.getuid!()) return DEFAULT_DATA_DIR;
  }
  const home = os.homedir();
  return path.isAbsolute(home) ? path.join(home, DEFAULT_DATA_DIR) : DEFAULT_DATA_DIR;
}

/** A path as people write it: `~/.api-debugger`. */
export function shortPath(file: string): string {
  const home = os.homedir();
  return path.isAbsolute(home) && home !== path.parse(home).root && file.startsWith(home + path.sep) ? `~${file.slice(home.length)}` : file;
}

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

const textList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && !!v.trim()) : [];

function sanitizeRequest(raw: Partial<SavedRequest>): SavedRequest {
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : newRequestId(),
    name: typeof raw.name === 'string' && raw.name ? raw.name : 'Untitled',
    ...(typeof raw.folder === 'string' && normalizeFolder(raw.folder) ? { folder: normalizeFolder(raw.folder) } : {}),
    method: typeof raw.method === 'string' && raw.method ? raw.method.toUpperCase() : 'GET',
    url: typeof raw.url === 'string' ? raw.url : '',
    headers:
      raw.headers && typeof raw.headers === 'object' && !Array.isArray(raw.headers)
        ? Object.fromEntries(Object.entries(raw.headers).map(([k, v]) => [k, String(v)]))
        : {},
    ...(typeof raw.auth === 'string' && raw.auth.trim() ? { auth: raw.auth.trim() } : {}),
    ...(raw.body !== undefined && raw.body !== ''
      ? { body: typeof raw.body === 'string' ? raw.body : JSON.stringify(raw.body, null, 2) }
      : {}),
    ...(textList(raw.form).length ? { form: textList(raw.form) } : {}),
    ...(textList(raw.checks).length ? { checks: textList(raw.checks) } : {}),
    ...(isObject(raw.save) && Object.keys(raw.save).length
      ? { save: Object.fromEntries(Object.entries(raw.save).map(([k, v]) => [k, String(v)])) }
      : {}),
    ...(typeof raw.retry === 'string' && raw.retry.trim() ? { retry: raw.retry.trim() } : {}),
  };
}

const isObject = (value: unknown): value is object => !!value && typeof value === 'object' && !Array.isArray(value);

/** Copy-pasted requests can share an id; editing or deleting one would then hit both. */
function withUniqueIds(requests: SavedRequest[]): SavedRequest[] {
  const seen = new Set<string>();
  return requests.map((request) => {
    const id = seen.has(request.id) ? newRequestId() : request.id;
    seen.add(id);
    return { ...request, id };
  });
}

/**
 * Stores collections as plain, diff-friendly JSON files:
 * `<dataDir>/collections/<collection-id>.json`.
 */
export class CollectionStore {
  readonly dir: string;
  /** Files the last `list()` could not read as a collection. They are left untouched. */
  unreadable: string[] = [];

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
    this.unreadable = [];
    const ids = names
      .filter((n) => n.endsWith('.json'))
      .map((n) => n.slice(0, -'.json'.length))
      .sort((a, b) => a.localeCompare(b));
    for (const id of ids) {
      try {
        const raw = JSON.parse(await readDataFile(this.file(id)));
        collections.push({
          id,
          name: typeof raw.name === 'string' && raw.name ? raw.name : id,
          ...(typeof raw.auth === 'string' && raw.auth.trim() ? { auth: raw.auth.trim() } : {}),
          requests: Array.isArray(raw.requests) ? withUniqueIds(raw.requests.filter(isObject).map(sanitizeRequest)) : [],
        });
      } catch {
        // Skip unreadable files rather than refusing to start.
        this.unreadable.push(`${id}.json`);
      }
    }
    return collections;
  }

  async save(collection: Collection): Promise<void> {
    const { id, ...content } = collection;
    await writePrivateFile(this.file(id), JSON.stringify(content, null, 2) + '\n');
  }

  async remove(id: string): Promise<void> {
    await fs.rm(this.file(id), { force: true });
  }

  /** Creates a collection with a unique id derived from its name. */
  async create(name: string): Promise<Collection> {
    // By file name, so an unreadable collection file is never overwritten.
    const files = await fs.readdir(this.dir).catch(() => [] as string[]);
    const existing = new Set(files.map((n) => n.toLowerCase().replace(/\.json$/, '')));
    const base = slugify(name);
    let id = base;
    for (let i = 2; existing.has(id); i++) id = `${base}-${i}`;
    const collection: Collection = { id, name, requests: [] };
    await this.save(collection);
    return collection;
  }
}
