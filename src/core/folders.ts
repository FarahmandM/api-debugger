import { SavedRequest } from './types.js';

/** Deeper folders are joined into the last one, which keeps the tree readable. */
const MAX_DEPTH = 10;

/** `" Users / Admin/ "` → `Users/Admin`. */
export function normalizeFolder(folder: string): string {
  const parts = folder.split('/').map((p) => p.trim()).filter(Boolean);
  return (parts.length > MAX_DEPTH ? [...parts.slice(0, MAX_DEPTH - 1), parts.slice(MAX_DEPTH - 1).join(' - ')] : parts).join('/');
}

export interface Folder {
  name: string;
  /** Names of all folders on the way, joined with `/`. */
  path: string;
  entries: (Folder | SavedRequest)[];
}

export const isFolder = (entry: Folder | SavedRequest): entry is Folder => 'entries' in entry;

/** Groups requests by their `folder`. Everything stays in the order it first appears. */
export function buildFolders(requests: SavedRequest[]): Folder {
  const root: Folder = { name: '', path: '', entries: [] };
  const known = new Map<string, Folder>([['', root]]);
  for (const request of requests) {
    let parent = root;
    for (const name of (request.folder ?? '').split('/').filter(Boolean)) {
      const path = parent.path ? `${parent.path}/${name}` : name;
      let folder = known.get(path);
      if (!folder) {
        folder = { name, path, entries: [] };
        known.set(path, folder);
        parent.entries.push(folder);
      }
      parent = folder;
    }
    parent.entries.push(request);
  }
  return root;
}

/** Requests in the order the tree shows them, which is also the order `run` sends them. */
export function inTreeOrder(requests: SavedRequest[]): SavedRequest[] {
  const flat = (folder: Folder): SavedRequest[] => folder.entries.flatMap((e) => (isFolder(e) ? flat(e) : [e]));
  return flat(buildFolders(requests));
}

export const isInFolder = (request: SavedRequest, path: string): boolean =>
  request.folder === path || (request.folder?.startsWith(`${path}/`) ?? false);
