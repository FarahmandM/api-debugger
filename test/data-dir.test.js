import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { shortPath } from '../dist/core/collections.js';
import { tempDir } from './helpers.js';

const BIN = fileURLToPath(new URL('../bin/api-debugger.js', import.meta.url));

test('data is kept in the home folder, unless the current folder has its own', async () => {
  const home = await tempDir();
  const project = path.join(home, 'project');
  const inside = path.join(project, 'src');
  await fs.mkdir(inside, { recursive: true });
  await fs.writeFile(path.join(home, 'api.json'), JSON.stringify({ openapi: '3.0.0', info: { title: 'Api' }, servers: [{ url: 'http://x' }], paths: { '/a': { get: {} } } }));
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const cli = (cwd, ...args) => promisify(execFile)(process.execPath, [BIN, ...args], { cwd, env }).then((r) => r.stdout, (e) => e.stderr);
  const collections = (dir) => fs.readdir(path.join(dir, '.api-debugger', 'collections')).catch(() => null);
  const file = path.join(home, 'api.json');

  assert.match(await cli(project, 'run', 'x'), /no collections in ~[\\/]\.api-debugger/);
  await cli(project, 'import', file);
  assert.deepEqual([await collections(home), await collections(project)], [['api.json'], null]);

  await fs.mkdir(path.join(project, '.api-debugger'));
  await cli(project, 'import', file);
  assert.deepEqual([await collections(home), await collections(project)], [['api.json'], ['api.json']]);

  // Folders above the current one aren't searched.
  await cli(inside, 'import', file);
  assert.deepEqual([(await collections(home)).length, (await collections(project)).length, await collections(inside)], [2, 1, null]);

  await cli(project, 'import', file, '--dir', path.join(inside, '.api-debugger'));
  assert.deepEqual(await collections(inside), ['api.json']);
});

test('paths in the home folder are shown with ~', () => {
  assert.equal(shortPath(path.join(os.homedir(), 'a')), `~${path.sep}a`);
  assert.equal(shortPath('.api-debugger'), '.api-debugger');
  assert.equal(shortPath(`${os.homedir()}x`), `${os.homedir()}x`);
});
