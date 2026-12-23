import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

/** Owner-only modes: logs and collections can hold private data. */
export const PRIVATE_FILE_MODE = 0o600;
export const PRIVATE_DIR_MODE = 0o700;

/**
 * Writes a file atomically (temp file + rename) and readable by its owner
 * only. Missing directories are created owner-only too; existing ones are
 * left as they are. The temp file gets a random name and is created
 * exclusively, so a planted file or symlink is never followed.
 */
export async function writePrivateFile(filepath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filepath), { recursive: true, mode: PRIVATE_DIR_MODE });
  const tmp = `${filepath}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmp, content, { mode: PRIVATE_FILE_MODE, flag: 'wx' });
    await fs.rename(tmp, filepath);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
}

/**
 * Tightens existing files and folders to owner-only. Used on the TUI's data
 * directory, which older versions created with the default (often
 * world-readable) permissions. Errors are ignored: on Windows, or for files
 * owned by someone else, there is nothing useful to do.
 */
export async function restrictPermissions(entries: { path: string; dir?: boolean }[]): Promise<void> {
  for (const entry of entries) {
    try {
      const stat = await fs.stat(entry.path);
      const mode = entry.dir ? PRIVATE_DIR_MODE : PRIVATE_FILE_MODE;
      if ((stat.mode & 0o777) !== mode) await fs.chmod(entry.path, mode);
    } catch {
      /* missing or not ours */
    }
  }
}
