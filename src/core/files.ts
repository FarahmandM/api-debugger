import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

/** Owner-only modes: logs and collections can hold private data. */
export const PRIVATE_FILE_MODE = 0o600;
export const PRIVATE_DIR_MODE = 0o700;

const isDenied = (err: unknown) => ['EACCES', 'EPERM', 'EROFS'].includes((err as NodeJS.ErrnoException).code ?? '');

const noPermission = (folder: string) => `No permission to save in ${path.resolve(folder)}. Start in a folder of your own, or use --dir`;

/** Why nothing can be saved in a folder, which may not exist yet. Undefined when it can. */
export async function whyNotWritable(folder: string): Promise<string | undefined> {
  for (let at = path.resolve(folder); ; at = path.dirname(at)) {
    try {
      await fs.access(at, fs.constants.W_OK | fs.constants.X_OK);
      return undefined;
    } catch (err) {
      if (isDenied(err)) return noPermission(at);
      // Missing: then its parent must allow creating it. Anything else is reported when saving.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || at === path.dirname(at)) return undefined;
    }
  }
}

/**
 * Writes a file atomically (temp file + rename) and readable by its owner
 * only. Missing directories are created owner-only too; existing ones are
 * left as they are. The temp file gets a random name and is created
 * exclusively, so a planted file or symlink is never followed. `mode` is for
 * files that others may read.
 */
export async function writePrivateFile(filepath: string, content: string, mode = PRIVATE_FILE_MODE): Promise<void> {
  await fs.mkdir(path.dirname(filepath), { recursive: true, mode: PRIVATE_DIR_MODE });
  const tmp = `${filepath}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmp, content, { mode, flag: 'wx' });
    await fs.rename(tmp, filepath);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
}

const MAX_FILE_SIZE = 500 * 1024 * 1024;

/**
 * Reads a file of the data directory. A repository could ship one as a link
 * to an endless device or a pipe, so only regular files of a sane size are read.
 */
export async function readDataFile(filepath: string): Promise<string> {
  const stat = await fs.stat(filepath);
  if (!stat.isFile()) throw new Error(`${filepath} is not a file`);
  if (stat.size > MAX_FILE_SIZE) throw new Error(`${filepath} is too large`);
  return fs.readFile(filepath, 'utf-8');
}

/**
 * Tightens existing files and folders to owner-only. Used on the TUI's data
 * directory, which older versions created with the default (often
 * world-readable) permissions.
 *
 * Only the exact paths given are touched (nothing is listed or recursed
 * into), and only when they are a real file or folder of the expected kind
 * owned by the current user. Symlinks are skipped, never followed: a
 * repository could ship `.api-debugger` as a link to somewhere else, and
 * that target's permissions are not ours to change. Errors are ignored: on
 * Windows there is nothing useful to do.
 */
export async function restrictPermissions(entries: { path: string; dir?: boolean }[]): Promise<void> {
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  for (const entry of entries) {
    try {
      const stat = await fs.lstat(entry.path);
      if (stat.isSymbolicLink()) continue;
      if (entry.dir ? !stat.isDirectory() : !stat.isFile()) continue;
      if (uid !== undefined && stat.uid !== uid) continue;
      const mode = entry.dir ? PRIVATE_DIR_MODE : PRIVATE_FILE_MODE;
      if ((stat.mode & 0o777) !== mode) await fs.chmod(entry.path, mode);
    } catch {
      /* missing or not ours */
    }
  }
}
