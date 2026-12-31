import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import React from 'react';
import { render } from 'ink-testing-library';
import * as L from '../dist/index.js';
import { runDiffCommand, runExportCommand, runImportCommand } from '../dist/commands.js';
import { App } from '../dist/tui/App.js';
import { createAppStore } from '../dist/store/useAppStore.js';
import { tempDir, startEchoServer, delay } from './helpers.js';

const log = (body, { status = 200, url = 'https://a.test/x', method = 'GET', headers = {}, request = {} } = {}) => ({
  request: { method, url, headers: {}, ...request }, response: { status, statusText: '', headers, body }, duration: 5, timestamp: '2026-01-01T00:00:01.000Z',
});
const diff = (a, b, o) => L.diffLogs(log(a), log(b), o).map(L.formatDiffEntry);
const io = () => {
  const lines = [];
  return { lines, stdout: (s) => lines.push(s), stderr: (s) => lines.push(s), get text() { return lines.join('\n'); } };
};

test('diff finds what changed in JSON', () => {
  assert.deepEqual(diff({ a: 1, b: { c: [1, 2] }, d: 'x' }, { d: 'x', b: { c: [1, 3] }, e: null }), ['- json.a: 1', '~ json.b.c[1]: 2 → 3', '+ json.e: null']);
  assert.deepEqual(diff({ a: 1, b: 2 }, { b: 2, a: 1 }), [], 'key order does not matter');
  assert.deepEqual(diff([1, 2, 3, 4], [1, 9, 2, 3, 4]), ['+ json[1]: 9'], 'one new item is one difference');
  assert.deepEqual(diff([{ id: 1 }, { id: 2 }], [{ id: 2 }]), ['- json[0]: {"id":1}']);
  assert.deepEqual(diff({ a: 1 }, { a: '1' }), ['~ json.a: 1 → "1"']);
  assert.deepEqual(diff({ 'odd name': 1 }, {}), ['- json["odd name"]: 1']);
  assert.deepEqual(diff({ a: 1 }, 'text'), ['~ json: {"a":1} → "text"']);
  assert.deepEqual(diff({ a: 1 }, undefined), ['- json: {"a":1}']);
  assert.deepEqual(diff({ __proto__: null, constructor: 1 }, {}), ['- json.constructor: 1']);
  assert.deepEqual(L.diffLogs(log({}, { headers: { ETag: '1', Date: 'a' } }), log({}, { status: 500, headers: { etag: '2', date: 'b' } }), { headers: true }).map((e) => e.path), ['status', 'header.etag']);
});

test('diff ignores what it is told to', () => {
  const a = { at: 1, items: [{ id: 1, t: 1 }, { id: 2, t: 1 }] };
  const b = { at: 2, items: [{ id: 0, t: 5 }, { id: 1, t: 2 }, { id: 2, t: 2 }], extra: 1 };
  assert.deepEqual(diff(a, b, { ignore: ['json.at', 'json.items[*].t', 'json.extra'] }), ['+ json.items[0]: {"id":0,"t":5}']);
  assert.deepEqual(diff(a, b, { ignore: ['json'] }), []);
  assert.deepEqual(diff('a', 'b', { ignore: ['body'] }), []);
  for (const bad of ['', 'foo', 'json.', 'json..a', 'jsonx']) assert.throws(() => diff(a, b, { ignore: [bad] }), /Can't ignore/, bad);
});

test('diff compares text by line, and stays fast on large or deep input', () => {
  assert.deepEqual(diff('a\nb\nc\nd', 'a\nc\nx\nd'), ['- line 2: "b"', '+ line 3: "x"']);
  const start = performance.now();
  assert.equal(diff(Array(50_000).fill('a').join('\n'), Array(50_000).fill('b').join('\n')).length, 1000);
  assert.equal(diff(Array.from({ length: 100_000 }, (_, i) => i), Array.from({ length: 100_000 }, (_, i) => -i - 1)).length, 1000);
  const deep = (leaf) => { let v = leaf; for (let i = 0; i < 3000; i++) v = [v, Array(20).fill(i)]; return v; };
  assert.equal(diff(deep(1), deep(2)).length, 1);
  assert.ok(performance.now() - start < 4000, `${performance.now() - start}ms`);
});

test('the diff command pairs requests and has exit codes like diff', async () => {
  const dir = await tempDir();
  const file = async (name, logs) => {
    await fs.writeFile(path.join(dir, name), typeof logs === 'string' ? logs : JSON.stringify(logs));
    return path.join(dir, name);
  };
  const a = await file('a.json', [log({ n: 1, token: 'aaa-secret' }), log('x', { method: 'POST' })]);
  const b = await file('b.json', [log({ n: 1, token: 'bbb-secret' }, { url: 'https://b.test/x' }), log('x', { method: 'POST' })]);
  const c = await file('c.json', [log('\u001b[2J\n::error::', { method: 'POST' })]);
  let out = io();
  assert.equal(await runDiffCommand(a, b, {}, out), 0);
  assert.match(out.text, /2 compared, no differences[\s\S]*masked values can't be compared/);
  assert.ok(!out.text.includes('-secret'));
  assert.equal(await runDiffCommand(a, b, { redact: false }, (out = io())), 1);
  assert.match(out.text, /~ json.token: "aaa-secret" → "bbb-secret"/);
  assert.equal(await runDiffCommand(a, c, {}, (out = io())), 1);
  assert.match(out.text, /only in .*a\.json/);
  assert.ok(!out.text.includes('\u001b[2J'));
  for (const bad of [path.join(dir, 'none.json'), await file('d.json', '{}'), await file('e.json', 'x')]) assert.equal(await runDiffCommand(a, bad, {}, io()), 2);
  assert.equal(await runDiffCommand(a, b, { ignore: ['nope'] }, io()), 2);
});

test('HAR files are written, appended to, and never replace something else', async () => {
  const dir = await tempDir();
  const har = path.join(dir, 'x.har');
  await L.exportToJson(log({ a: 1 }, { url: 'https://a.test/x?q=1', headers: { 'content-type': 'application/json' } }), har);
  await L.exportToJson(log(undefined, { method: 'POST', request: { form: true, body: { a: '1', f: '[file me.png]' } } }), har);
  const { log: l } = JSON.parse(await fs.readFile(har, 'utf8'));
  assert.deepEqual([l.version, l.entries.length, l.entries[0].startedDateTime, l.entries[0].request.queryString[0].name], ['1.2', 2, '2026-01-01T00:00:00.995Z', 'q']);
  assert.deepEqual(l.entries[0].response.content, { size: 7, mimeType: 'application/json', text: '{"a":1}' });
  assert.deepEqual(l.entries[1].request.postData.params, [{ name: 'a', value: '1' }, { name: 'f', fileName: 'me.png' }]);
  await fs.writeFile(har, '[]');
  await assert.rejects(L.exportToJson(log(1), har), /left unchanged/);
  assert.equal(await fs.readFile(har, 'utf8'), '[]');

  await fs.writeFile(path.join(dir, 'history.json'), JSON.stringify([log({ password: 'hunter2-x' })]));
  const out = path.join(dir, 'out.har');
  assert.equal(await runExportCommand(out, { dir }, io()), 0);
  assert.ok(!(await fs.readFile(out, 'utf8')).includes('hunter2-x'));
  assert.equal(await runExportCommand(out, { dir }, io()), 1, 'exists already');
  assert.equal(await runExportCommand(path.join(dir, 'out.json'), { dir }, io()), 1);
});

test('HAR import takes the API requests and leaves secrets out', async () => {
  const e = (method, url, { type, mime = 'application/json', headers = {}, postData } = {}) => ({
    _resourceType: type, request: { method, url, headers: Object.entries(headers).map(([name, value]) => ({ name, value })), postData }, response: { content: { mimeType: mime } },
  });
  const entries = [
    e('GET', 'https://app.test/', { type: 'document', mime: 'text/html' }),
    e('GET', 'https://app.test/a.png', { type: 'image', mime: 'image/png' }),
    e('OPTIONS', 'https://api.test/me', { type: 'fetch' }),
    e('GET', 'https://api.test/me?api_key=key-one&page=2#x', { type: 'fetch', headers: { ':authority': 'x', Authorization: 'Bearer token-one', Cookie: 's=cookie-one', 'User-Agent': 'x', 'sec-fetch-mode': 'cors', Accept: 'application/json', 'X-Trace': '1' } }),
    e('GET', 'https://api.test/me?api_key=key-one&page=2', { type: 'xhr', headers: { Authorization: 'Bearer token-one' } }),
    e('GET', 'https://other.test/me', { type: 'fetch', headers: { Authorization: 'Bearer token-one' } }),
    e('POST', 'https://api.test/login', { type: 'fetch', postData: { mimeType: 'application/json', text: '{"user":"ada","password":"pass-one","n":9007199254740993}' } }),
    e('POST', 'https://api.test/form', { type: 'fetch', postData: { mimeType: 'application/x-www-form-urlencoded', text: 'a=1&password=pass-two' } }),
    e('POST', 'https://api.test/up', { type: 'fetch', headers: { 'Content-Type': 'multipart/form-data; boundary=x' }, postData: { mimeType: 'multipart/form-data', params: [{ name: 't', value: 'v' }, { name: 'bad', value: '@/etc/passwd' }, { name: 'f', fileName: 'me.png' }] } }),
    e('GET', 'wss://api.test/ws', { type: 'websocket' }), { request: null }, 5,
  ];
  const r = L.readHar({ log: { entries } });
  assert.equal(r.name, 'api-test');
  assert.deepEqual(r.requests.map((q) => `${q.folder} ${q.name}`), ['api.test GET /me', 'other.test GET /me', 'api.test POST /login', 'api.test POST /form', 'api.test POST /up']);
  const [me, other, login, form, up] = r.requests;
  assert.equal(me.url, 'https://api.test/me?api_key={{api_key}}&page=2');
  assert.deepEqual(me.headers, { Authorization: 'Bearer {{token}}', Accept: 'application/json', 'X-Trace': '1' });
  assert.equal(other.headers.Authorization, 'Bearer {{token_2}}', "another host doesn't share the variable");
  assert.ok(login.body.includes('"password": "{{password}}"') && login.body.includes('9007199254740993'));
  assert.equal(form.body, 'a=1&password={{password_2}}');
  assert.deepEqual([up.form, up.headers], [['t=v', 'f=@me.png'], {}]);
  assert.ok(!/-one|-two/.test(JSON.stringify(r)));
  assert.match(r.notes.join('\n'), /cookies were not imported[\s\S]*1 form field/);
  assert.throws(() => L.readHar({ log: { entries: [] } }), /no API requests/);

  const dir = await tempDir();
  const file = path.join(dir, 'rec.har');
  await fs.writeFile(file, JSON.stringify({ log: { entries } }));
  const out = io();
  assert.equal(await runImportCommand(file, { dir }, out), 0);
  assert.match(out.text, /Imported 5 request[\s\S]*no value yet[\s\S]*token_2/);
  // What we export can be imported again.
  await fs.writeFile(file, JSON.stringify(L.toHar([log({}, { request: { headers: { authorization: '[REDACTED]' } } })])));
  assert.equal(await runImportCommand(file, { dir }, io()), 0);
});

test('the TUI marks a response, shows a Diff tab, and retries', async (t) => {
  const server = await startEchoServer();
  t.after(() => server.close());
  let n = 0;
  const fetchImpl = async () => new Response(JSON.stringify({ n: ++n, token: `tok-${n}` }), { headers: { 'content-type': 'application/json' } });
  const dir = await tempDir();
  await new L.CollectionStore(dir).save({
    id: 'c', name: 'c',
    requests: [
      { id: '1', name: 'A', method: 'GET', url: server.url, headers: {} },
      { id: '2', name: 'Poll', method: 'GET', url: server.url, headers: {}, retry: '9 every 5ms', checks: ['json.n >= 5'] },
      { id: '3', name: 'Forever', method: 'GET', url: server.url, headers: {}, retry: '9 every 5m', checks: ['json.n == 0'] },
    ],
  });
  const store = createAppStore({ dataDir: dir, fetch: fetchImpl });
  await store.getState().load();
  const app = render(React.createElement(App, { store }));
  t.after(() => app.unmount());
  const press = async (k) => { app.stdin.write(k); await delay(40); };
  const idle = async () => { for (let i = 0; i < 100 && store.getState().sending; i++) await delay(10); await delay(30); };

  await press('\x1b[B');
  await press('m');
  assert.match(store.getState().status.text, /Select a request that was sent/);
  await press('s');
  await idle();
  assert.ok(!app.lastFrame().includes('Diff'));
  await press('m');
  await press('v');
  await press('v');
  assert.equal(store.getState().view, 'diff');
  assert.match(app.lastFrame(), /No differences/);
  await press('s');
  await idle();
  assert.equal(store.getState().view, 'diff', 'stays open when sending again');
  assert.match(app.lastFrame(), /~ json\.n: 1 → 2/);
  assert.match(app.lastFrame(), /Masked values can't be compared/);
  assert.ok(!app.lastFrame().includes('tok-'));
  await press('r');
  assert.match(app.lastFrame(), /"tok-1" → "tok-2"/);
  await press('m');
  assert.equal(store.getState().marked, null);
  assert.equal(store.getState().view, 'response');

  await press('\x1b[B');
  await press('s');
  await idle();
  assert.match(store.getState().status.text, /200.*3 tries.*1 check passed/);
  await press('\x1b[B');
  await press('s');
  await delay(50);
  assert.match(store.getState().status.text, /Try 2 of 9 in 300s, Esc stops/);
  await press('\x1b');
  await idle();
  assert.equal(store.getState().sending, false);

  // The editor keeps the field, and refuses a mistake.
  await press('e');
  const { editor, saveEditor } = store.getState();
  assert.equal(editor.initial.retry, '9 every 5m');
  assert.equal(await saveEditor({ ...editor.initial, retry: 'often' }), false);
  assert.equal(await saveEditor({ ...editor.initial, retry: '2 every 1s' }), true);
  assert.equal((await new L.CollectionStore(dir).list())[0].requests[2].retry, '2 every 1s');
});
