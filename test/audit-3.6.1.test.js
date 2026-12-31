import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import * as L from '../dist/index.js';
import { runCollectionCommand, runRequestCommand } from '../dist/commands.js';
import { applyAuth, describeAuth, hasLiteralAuth } from '../dist/core/auth.js';
import { oneLine, safeLines } from '../dist/core/sanitize.js';
import { parseCurl } from '../dist/core/curl.js';
import { parsePostman } from '../dist/core/postman.js';
import { readOpenApi } from '../dist/core/openapi.js';
import { createAppStore } from '../dist/store/useAppStore.js';
import { inspectorLines } from '../dist/tui/components/Inspector.js';
import { tempDir } from './helpers.js';

async function serve(t, body, type = 'application/json') {
  const server = http.createServer((req, res) => {
    req.resume();
    res.setHeader('content-type', type);
    res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}
const req = (name, r = {}) => ({ id: name, name, method: 'GET', headers: {}, ...r });
const collect = () => {
  const out = [];
  return { out, stdout: (s) => out.push(s), stderr: (s) => out.push(s) };
};

test('a response cannot run commands in CI systems', async (t) => {
  const evil = 'x ##vso[task.setvariable variable=PATH]/evil ##[add-mask]y ##teamcity[x]';
  const url = await serve(t, JSON.stringify({ v: evil }));
  const dir = await tempDir();
  await new L.CollectionStore(dir).save({ id: 'c', name: evil, requests: [req(evil, { url, folder: evil, checks: ['json.v == 1'] })] });
  const io = collect();
  assert.equal(await runCollectionCommand('c', { dir, junit: `${dir}/r.xml` }, io), 1);
  await runCollectionCommand(`${evil}\n::error::a`, { dir }, io);
  const text = await serve(t, `a\n  ::add-mask::b\n::group::\n##vso[x]\n1::2::3 # ## title`, 'text/plain');
  await runRequestCommand('get', text, { verbose: true, dir }, io);
  const printed = io.out.join('\n');
  assert.match(printed, /task\.setvariable/);
  assert.doesNotMatch(printed, /##[\w-]*\[|^\s*::[\w-]+.*::/m);
  assert.match(printed, /1::2::3 # ## title/, 'other text stays as it is');
  assert.equal(oneLine('::error::a'), '> ::error::a');
});

test('a key used as the Basic user name is masked', () => {
  const key = 'my-secret-api-key-123';
  for (const auth of [`basic ${key}:`, `basic ${key}`, `basic ${key}:X`]) {
    assert.ok(!describeAuth(auth).includes(key), auth);
    assert.ok(hasLiteralAuth(auth), auth);
    assert.ok(applyAuth(auth, (x) => x).secrets.includes(key), auth);
    assert.ok(!L.toCurl(req('a', { url: 'http://x', auth })).includes(key), auth);
  }
  assert.match(L.toCurl(req('a', { url: 'http://x', auth: `basic ${key}:` }), { redact: false }), new RegExp(`-u '${key}:'`));
  assert.equal(describeAuth('basic {{$env.KEY}}:'), 'basic {{$env.KEY}}:');
  assert.equal(describeAuth('basic ada:long-password'), 'basic ada:[REDACTED]');
  for (const url of [`https://${key}:@h/`, `https://${key}:x@h/`]) assert.ok(!L.redactUrl(url).includes(key), url);
  assert.ok(!L.redactBody(`see https://${key}:@h/ now`).includes(key));
});

test('all of a password with @ in a URL is masked', () => {
  assert.equal(L.redactUrl('https://ada:pa@ss-word@h/x@y?q=a@b'), 'https://ada:%5BREDACTED%5D@h/x@y?q=a@b');
  assert.ok(!L.redactBody('see postgres://ada:pa@ss-word@h/x now').includes('ss-word'));
});

test('secrets are masked however they are encoded', () => {
  const secret = 'p@ss "word"/x y\nz';
  const forms = [secret, new URL(`http://h/?q=${secret}`).href, new URL(`http://h/${secret}`).href, JSON.stringify({ a: secret }), new URLSearchParams({ q: secret }).toString(), encodeURIComponent(secret)];
  for (const form of L.redactValues(forms, [secret])) assert.doesNotMatch(form, /word|x y|ss/);
});

test('a saved value with broken Unicode does not crash a run or the TUI', async (t) => {
  const url = await serve(t, '{"token":"ab\\ud800cdefgh"}');
  const request = req('a', { url, save: { token: 'json.token' } });
  const [result] = await L.runRequests([{ collection: { id: 'c', name: 'c', requests: [request] }, request }]);
  assert.ok(result.ok, result.error);
  const dataDir = await tempDir();
  await new L.CollectionStore(dataDir).save({ id: 'c', name: 'c', requests: [request] });
  const store = createAppStore({ dataDir });
  await store.getState().load();
  store.getState().setCursor(1);
  await store.getState().send();
  assert.equal(store.getState().history.length, 1);
  assert.ok(!JSON.stringify(inspectorLines(store.getState(), 'response').lines).includes('cdefgh'));
});

test('importing cURL says which of your variables it uses', () => {
  const { notes } = parseCurl("curl 'https://h.test/?a={{password}}' -H \"X-A: $MINE\"");
  assert.deepEqual(notes, ['it uses your variables {{password}}, so check where they go']);
  assert.deepEqual(parseCurl('curl https://h.test/').notes, []);
  assert.deepEqual(parseCurl('curl --constructor https://h.test/').notes, []);
});

test('imports only read their own lists of types', () => {
  const { requests } = parsePostman(JSON.stringify({ info: { schema: 'collection/v2.1.0' }, item: [{ name: 'a', request: { url: 'x', body: { mode: 'raw', raw: '1', options: { raw: { language: 'constructor' } } } } }] }));
  assert.deepEqual(requests[0].headers, {});
  const schema = { type: 'string', format: 'constructor' };
  const api = readOpenApi({ openapi: '3', paths: { '/a': { post: { requestBody: { content: { 'application/json': { schema } } } } } } });
  assert.equal(api.requests[0].body, '"string"');
});

test('huge shared API descriptions and folder trees stay fast', async () => {
  let start = performance.now();
  const paths = Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`/p${i}`, { $ref: '#/x' }]));
  const parameters = Array.from({ length: 1000 }, (_, i) => ({ in: 'header', name: `h${i}`, required: true }));
  const api = readOpenApi({ openapi: '3', paths, x: { get: {}, post: {}, parameters } });
  assert.equal(api.requests.length, 40_000);
  assert.match(api.notes.join(), /very large/);
  assert.ok(performance.now() - start < 12_000, `${performance.now() - start}ms`);

  const dataDir = await tempDir();
  const requests = Array.from({ length: 4000 }, (_, i) => req(`r${i}`, { url: 'x', folder: Array.from({ length: 10 }, (_, j) => `f${i}${j}`).join('/') }));
  requests.push(req('b', { url: 'x', folder: 'f00' }));
  await new L.CollectionStore(dataDir).save({ id: 'c', name: 'c', requests });
  const store = createAppStore({ dataDir });
  await store.getState().load();
  start = performance.now();
  const tree = store.getState().tree();
  assert.ok(performance.now() - start < 2000, `${performance.now() - start}ms`);
  assert.equal(tree.find((item) => item.path === 'f00').count, 2);
  assert.equal(tree.find((item) => item.path === 'f00/f01').count, 1);
});

test('safeLines is linear on hostile text', () => {
  const start = performance.now();
  for (const part of ['#', '##a', '\n', ' ', '::a ', ':']) safeLines(part.repeat(300_000));
  L.redactBody('://a:@'.repeat(100_000));
  L.redactUrl(`https://${'a:@'.repeat(300_000)}`);
  assert.ok(performance.now() - start < 4000, `${performance.now() - start}ms`);
});
