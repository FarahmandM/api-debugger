import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createAppStore } from '../dist/store/useAppStore.js';
import { tempDir } from './helpers.js';

test('the TUI says what to do when it cannot save', { skip: process.platform === 'win32' }, async (t) => {
  const dir = await tempDir();
  await fs.chmod(dir, 0o555);
  // Root may write anywhere, so become `nobody` for the rest of this file.
  if (process.getuid() === 0) process.setuid(65534);
  t.after(() => fs.chmod(dir, 0o755).catch(() => undefined));
  const store = createAppStore({ dataDir: path.join(dir, '.api-debugger') });
  await store.getState().load();
  const expected = `No permission to save in ${dir}. Start in a folder of your own, or use --dir`;
  assert.deepEqual(store.getState().status, { text: expected, tone: 'warning' });

  store.getState().newRequest();
  store.getState().setStatus('');
  assert.equal(await store.getState().saveEditor({ ...store.getState().editor.initial, url: 'http://x' }), false);
  assert.deepEqual(store.getState().status, { text: expected, tone: 'error' });
  assert.equal(store.getState().mode, 'edit', 'what was typed is kept');
});

test('no warning in a folder that can be written', async () => {
  const store = createAppStore({ dataDir: path.join(await tempDir(), 'new', '.api-debugger') });
  await store.getState().load();
  assert.equal(store.getState().status, null);
});
