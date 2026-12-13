import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { exportToJson, loadHistory, saveHistory, CollectionStore, loadEnvironment } from '../dist/index.js';
import { tempDir } from './helpers.js';

const entry = (n) => ({
  request: { method: 'GET', url: `http://x/${n}`, headers: {} },
  response: { status: 200, statusText: 'OK', headers: {} },
  duration: n,
  timestamp: new Date().toISOString(),
});

test('exportToJson appends concurrently without losing entries', async () => {
  const file = path.join(await tempDir(), 'nested', 'log.json');
  await Promise.all(Array.from({ length: 25 }, (_, i) => exportToJson(entry(i), file)));
  const history = await loadHistory(file);
  assert.equal(history.length, 25);
  assert.deepEqual(history.map((h) => h.duration).sort((a, b) => a - b), Array.from({ length: 25 }, (_, i) => i));
});

test('exportToJson keeps only the newest maxEntries', async () => {
  const file = path.join(await tempDir(), 'log.json');
  for (let i = 0; i < 5; i++) await exportToJson(entry(i), file, 3);
  assert.deepEqual((await loadHistory(file)).map((h) => h.duration), [2, 3, 4]);
  await saveHistory([], file);
  assert.deepEqual(await loadHistory(file), []);
});

test('loadHistory tolerates missing and invalid files', async () => {
  const dir = await tempDir();
  assert.deepEqual(await loadHistory(path.join(dir, 'none.json')), []);
  await fs.writeFile(path.join(dir, 'bad.json'), '{oops');
  assert.deepEqual(await loadHistory(path.join(dir, 'bad.json')), []);
});

test('CollectionStore creates, lists, saves and removes collections', async () => {
  const dir = await tempDir();
  const store = new CollectionStore(dir);
  assert.deepEqual(await store.list(), []);

  const a = await store.create('Auth API');
  const b = await store.create('Auth API');
  assert.equal(a.id, 'auth-api');
  assert.equal(b.id, 'auth-api-2');

  await store.save({ ...a, requests: [{ id: 'r1', name: 'Login', method: 'post', url: 'http://x', headers: { a: 1 } }] });
  const listed = await store.list();
  assert.equal(listed.length, 2);
  assert.equal(listed[0].requests[0].method, 'POST');
  assert.deepEqual(listed[0].requests[0].headers, { a: '1' });

  const file = JSON.parse(await fs.readFile(path.join(dir, 'collections', 'auth-api.json'), 'utf8'));
  assert.equal(file.name, 'Auth API');
  assert.equal(file.id, undefined, 'id is the file name, not stored twice');

  await fs.writeFile(path.join(dir, 'collections', 'broken.json'), 'nope');
  assert.equal((await store.list()).length, 2, 'unreadable files are skipped');

  await store.remove('auth-api-2');
  assert.deepEqual((await store.list()).map((c) => c.id), ['auth-api']);
});

test('loadEnvironment reads environment.json', async () => {
  const dir = await tempDir();
  assert.deepEqual(await loadEnvironment(dir), {});
  await fs.writeFile(path.join(dir, 'environment.json'), JSON.stringify({ base: 'http://h', port: 80 }));
  assert.deepEqual(await loadEnvironment(dir), { base: 'http://h', port: '80' });
});
