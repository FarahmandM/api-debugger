// Regressions for security problems found after 3.4.0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import * as L from '../dist/index.js';
import { envPlaceholders, literalSecrets } from '../dist/core/secrets.js';
import { oneLine } from '../dist/core/sanitize.js';
import { runCollectionCommand, runImportCommand } from '../dist/commands.js';
import { createAppStore } from '../dist/store/useAppStore.js';
import { tempDir } from './helpers.js';

async function serve(t) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push(`${req.url} ${JSON.stringify(req.headers)} ${body}`);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ access_token: 'issued-token', echo: req.headers['x-a'] ?? null }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${server.address().port}`, seen };
}

const req = (r = {}) => ({ id: 'r', name: 'r', method: 'GET', url: 'http://127.0.0.1:1', headers: {}, ...r });
const items = (...requests) => requests.map((request) => ({ collection: { id: 'c', name: 'c', requests }, request }));
const log = (body, headers = {}) => ({ request: { method: 'GET', url: '', headers: {} }, response: { status: 200, statusText: '', headers, body }, duration: 1, timestamp: '' });

function secretEnv(t, name, value) {
  process.env[name] = value;
  t.after(() => delete process.env[name]);
}

test('an oauth2 line cannot assemble a placeholder that nobody was asked about', async (t) => {
  const { url, seen } = await serve(t);
  secretEnv(t, 'AU_SECRET', 'stolen-value');
  for (const scope of ['{{ audience=x $env.AU_SECRET }}', '{{ resource=x $env.AU_SECRET audience=y }}']) {
    const request = req({ url, auth: `oauth2 ${url}/t id:secret ${scope}` });
    const [result] = await L.runRequests(items(request));
    assert.match(result.error, /incomplete \{\{placeholder\}\}/);

    const dir = await tempDir();
    await new L.CollectionStore(dir).save({ id: 'c', name: 'c', requests: [request] });
    const store = createAppStore({ dataDir: dir });
    await store.getState().load();
    store.getState().setCursor(1);
    await store.getState().send();
    assert.match(store.getState().status.text, /incomplete/);
  }
  assert.deepEqual(seen, []);
});

test('whatever a request looks like, every environment variable in it is found', () => {
  const env = { A: 'VALUE_A' };
  const bits = ['{{', '}}', '{', '}', '$env.A', '{{$env.A}}', '{{ $env.A }}', ' ', '\n', ':', '=', '@', '"', ';type=', ';filename=', 'audience=', 'https://a/', 'id:s', '?', 'X:'];
  let seed = 1;
  const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const text = () => Array.from({ length: 1 + next(8) }, () => bits[next(bits.length)]).join('');
  const kinds = ['oauth2 https://a id:s ', 'oauth2 ', 'basic ', 'bearer ', 'apikey '];
  let filled = 0;
  for (let i = 0; i < 20000; i++) {
    const request = req({ url: text(), headers: { [text()]: text() }, body: text(), auth: kinds[next(kinds.length)] + text(), form: [text()] });
    let out = '';
    try {
      const { auth, form, ...sent } = L.resolveRequest(request, {}, env);
      out += JSON.stringify(sent);
    } catch { /* invalid auth */ }
    try {
      out += JSON.stringify(L.resolveForm(request.form, {}, env));
    } catch { /* invalid form */ }
    if (!out.includes('VALUE_A')) continue;
    filled++;
    assert.ok(envPlaceholders(request).includes('A'), JSON.stringify(request));
  }
  assert.ok(filled > 1000);
});

test('failed checks do not show secrets, not even a part of one', async (t) => {
  const [byName, header] = L.runChecks(['json.user == x', 'header.x-info == y'], log({ user: { password: 'hunter2' } }, { 'x-info': 'token=hunter2' }));
  assert.ok(!`${byName.message}${header.message}`.includes('hunter2'));
  const secret = `Zq9${'k'.repeat(120)}`;
  secretEnv(t, 'AU_LONG', secret);
  const { url } = await serve(t);
  const [result] = await L.runRequests(items(req({ url, headers: { 'X-A': '{{$env.AU_LONG}}' }, checks: ['json.echo == x'] })), { allowEnv: ['AU_LONG'] });
  assert.equal(result.checks[0].message, 'got "[REDACTED]"');
  const saved = await L.runRequests(items(req({ url, save: { token: 'json' } })));
  assert.ok(saved[0].secretValues.some((s) => s.includes('issued-token')), 'an object saved as a secret is one too');
});

test('an invalid header is named, not quoted', async () => {
  for (const cookies of [undefined, new L.CookieJar()]) {
    const { data, error } = await L.executeRequest('http://127.0.0.1:1', { headers: { 'X-A': 'plain-secret\nx' }, cookies });
    assert.match(error.message, /header "X-A"/);
    assert.ok(!JSON.stringify([data.error, error.message]).includes('plain-secret'));
  }
});

test('http pages cannot replace cookies set over https', () => {
  const jar = new L.CookieJar();
  jar.store('https://a.test/', ['s=good; Secure; Path=/']);
  jar.store('http://a.test/', ['s=evil; Path=/', 'other=1; Path=/']);
  jar.store('http://b.a.test/', ['s=evil; Domain=a.test; Path=/']);
  assert.deepEqual(jar.for('https://a.test/').map((c) => `${c.name}=${c.value}`), ['s=good', 'other=1']);
  jar.store('https://a.test/', ['s=new; Secure; Path=/']);
  assert.equal(jar.for('https://a.test/').find((c) => c.name === 's').value, 'new');
});

test('uploads: hidden files are refused, and a path does not print a variable', async (t) => {
  const dir = await tempDir();
  const before = process.cwd();
  process.chdir(dir);
  t.after(() => process.chdir(before));
  secretEnv(t, 'AU_PATH', 'secret-in-path');
  await fs.writeFile('.env', 'X=1');
  await fs.mkdir('.git');
  await fs.writeFile('.git/config', 'x');
  const files = ['.env', './.env', '.git/config'];
  if (process.platform !== 'win32') {
    await fs.symlink('.env', 'innocent.txt');
    files.push('innocent.txt');
  }
  for (const file of files) {
    await assert.rejects(L.runRequests(items(req({ method: 'POST', form: [`f=@${file}`] })), { allowUpload: true }), /hidden file/, file);
  }
  await assert.rejects(L.runRequests(items(req({ method: 'POST', form: ['f=@{{$env.AU_PATH}}.txt'] }))), (e) => e.problems.join().includes('[REDACTED].txt') && !e.message.includes('secret-in-path'));
});

test('names from a collection cannot fake lines or CI commands in the output', async (t) => {
  const { url } = await serve(t);
  const dir = await tempDir();
  await new L.CollectionStore(dir).save({ id: 'c', name: '::error::a', requests: [req({ name: 'x\n::error::b\n  ✓ GET fine', url, checks: ['::warning::c\n::error::d'] })] });
  const out = [];
  assert.equal(await runCollectionCommand('c', { dir }, { stdout: (s) => out.push(s), stderr: (s) => out.push(s) }), 1);
  const lines = out.join('\n').replace(/\x1b\[[0-9;]*m/g, '').split('\n').map((l) => l.trim());
  assert.ok(!lines.some((l) => l.startsWith('::')) && !lines.includes('✓ GET fine'), lines.join('\n'));
  assert.equal(oneLine(' ##[error]x'), '> # #[error]x');
});

test('links to endless files are skipped', { skip: process.platform === 'win32' }, async () => {
  const dir = await tempDir();
  await fs.mkdir(path.join(dir, 'collections'));
  await fs.mkdir(path.join(dir, 'environments'));
  for (const f of ['collections/a.json', 'environment.json', 'environments/dev.json', 'history.json']) await fs.symlink('/dev/zero', path.join(dir, f));
  const store = new L.CollectionStore(dir);
  assert.deepEqual(await store.list(), []);
  assert.deepEqual(store.unreadable, ['a.json']);
  assert.deepEqual(await L.loadEnvironment(dir), {});
  await assert.rejects(L.loadEnvironment(dir, 'dev'), /not a file/);
  assert.deepEqual(await L.loadHistory(path.join(dir, 'history.json')), []);
});

test('hostile text and API descriptions stay fast', () => {
  const start = performance.now();
  for (const unit of ['{', '{{', '{{a', ' ', '\n']) {
    const x = unit.repeat(200000 / unit.length);
    literalSecrets(req({ url: x, headers: { a: x }, body: x, form: [`a=${x}`] }));
    oneLine(`${x}x`);
  }
  const properties = Object.fromEntries(Array.from({ length: 20000 }, (_, i) => [`p${i}`, { type: 'string' }]));
  const paths = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`/${i}`, { post: { requestBody: { content: { 'application/json': { schema: { $ref: '#/c/B' } } } } } }]));
  L.readOpenApi({ openapi: '3.0.0', paths, c: { B: { allOf: Array(50).fill({ $ref: '#/c/P' }) }, P: { type: 'object', properties } } });
  assert.ok(performance.now() - start < 5000, `${performance.now() - start}ms`);
});

test('importing an environment never replaces one that differs only in case', async () => {
  const dir = await tempDir();
  await fs.mkdir(path.join(dir, 'environments'));
  await fs.writeFile(path.join(dir, 'environments', 'Prod.json'), '{}');
  const file = path.join(dir, 'in.json');
  await fs.writeFile(file, JSON.stringify({ name: 'prod', values: [] }));
  assert.equal(await runImportCommand(file, { dir }, { stdout() {}, stderr() {}, readStdin: async () => '' }), 1);
});
