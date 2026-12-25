import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import axios from 'axios';
import * as L from '../dist/index.js';
import { expressDebugger } from '../dist/middleware/express.js';
import { createDebugAxios } from '../dist/middleware/axios.js';
import { runRequestCommand } from '../dist/commands.js';
import { createAppStore } from '../dist/store/useAppStore.js';
import { inspectorLines } from '../dist/tui/components/Inspector.js';
import { tempDir, delay } from './helpers.js';

const BIN = fileURLToPath(new URL('../bin/api-debugger.js', import.meta.url));

async function serve(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

const requestStore = async (url, options = {}, request = {}) => {
  const store = createAppStore({ dataDir: await tempDir(), ...options });
  const collections = [{ id: 'c', name: 'c', requests: [{ id: 'r', name: 'r', method: 'GET', url, headers: {}, ...request }] }];
  store.setState({ collections, cursor: 1 });
  return store;
};

test('names are masked in every text format', () => {
  const cases = [
    '{"password":"hunter2"}\n{"password":"hunter2"}',
    'event: x\ndata: {"token":"hunter2"}\n\n',
    '{"a":1,"password":"hunter2", "cut": "of',
    '{"password":"hunter2',
    '<a><password>hunter2</password></a>',
    '<user password="hunter2"/>',
    'mutation { login(password: "hunter2") { id } }',
    '--b\r\nContent-Disposition: form-data; name="password"\r\n\r\nhunter2\r\n--b--',
    'remember&password=hunter2',
    'user[token]=hunter2',
    'login failed for password=hunter2 today',
    'postgres://admin:hunter2@db/x',
  ];
  for (const text of cases) assert.ok(!L.redactBody(text).includes('hunter2'), text);
  assert.ok(!L.redactUrl('https://a/cb#access_token=hunter2&x=1').includes('hunter2'));
  assert.ok(!L.redactHeaders({ location: 'https://a/cb?access_token=hunter2' }).location.includes('hunter2'));
  for (const text of ['The token is invalid', 'a=1&b=2', '<title>Password reset</title>', 'x?q=a%20b']) {
    assert.equal(L.redactBody(text), text);
  }
  assert.deepEqual(L.redactBody({ link: 'https://a/b?x=1' }), { link: 'https://a/b?x=1' });
});

test('masking stays fast on hostile text', () => {
  const units = ['eyJab-', '-----BEGIN PRIVATE KEY-----', '"a":"', 'name="x"\r\n', '<a ', 'a="\\', '://a:', '{"a":1}\n', 'form-data; name="x"\r\n'];
  for (const unit of units) {
    const text = unit.repeat(Math.ceil(200_000 / unit.length));
    const start = performance.now();
    L.redactBody(text);
    assert.ok(performance.now() - start < 2000, `slow on ${JSON.stringify(unit)}`);
  }
});

test('large integers keep their exact value, also in saved logs', async (t) => {
  const url = await serve(t, (_, res) => res.end('{"id":9007199254740993,"password":"p"}'));
  const { data } = await L.executeRequest(url);
  assert.equal(JSON.stringify(L.redactLog(data).response.body), '{"id":9007199254740993,"password":"[REDACTED]"}');
  const file = path.join(await tempDir(), 'log.json');
  await L.exportToJson(data, file);
  await L.exportToJson(data, file);
  assert.equal((await fs.readFile(file, 'utf8')).match(/9007199254740993/g).length, 2);
});

test('a body that is cut off or stalls is an error, with what arrived', async (t) => {
  const url = await serve(t, (req, res) => {
    res.writeHead(200, { 'content-length': 100, 'content-type': 'text/plain' });
    res.write('partial');
    if (req.url === '/cut') setTimeout(() => req.socket.destroy(), 20);
  });
  for (const [where, timeout] of [['/cut', 0], ['/stall', 200]]) {
    const { data, error } = await L.executeRequest(url + where, { timeout });
    assert.ok(error, where);
    assert.equal(data.response.status, 200);
    assert.equal(data.response.body, 'partial');
  }
  assert.equal((await L.executeRequest('http://x', { timeout: 1e12, fetch: async () => new Response('ok') })).data.response.status, 200);
});

test('declared charsets are decoded and binary is not shown as text', async (t) => {
  const url = await serve(t, (req, res) => {
    if (req.url === '/latin') {
      res.setHeader('content-type', 'text/plain; charset=iso-8859-1');
      return res.end(Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    }
    res.end(Buffer.from([0x89, 0x50, 0xff, 0]));
  });
  assert.equal((await L.executeRequest(url + '/latin')).data.response.body, 'café');
  assert.equal((await L.executeRequest(url)).data.response.body, '[BINARY - 4 bytes]');
});

test('CLI --raw writes the exact bytes to a pipe', async (t) => {
  const bytes = Buffer.from([0x89, 0x50, 0xff, 0, 13, 10]);
  const url = await serve(t, (_, res) => res.end(bytes));
  const out = await new Promise((resolve, reject) =>
    execFile(process.execPath, [BIN, 'get', url, '--raw'], { encoding: 'buffer' }, (err, stdout) => (err ? reject(err) : resolve(stdout)))
  );
  assert.deepEqual(out, bytes);
});

test('CLI masks environment values by value and does not forward them to another origin', async (t) => {
  process.env.ROBUST_SECRET = 'plain-looking-value';
  t.after(() => delete process.env.ROBUST_SECRET);
  let leaked = false;
  const other = await serve(t, (_, res) => {
    leaked = true;
    res.end();
  });
  const url = await serve(t, (req, res) => {
    if (req.url === '/go') return res.writeHead(307, { location: other }).end();
    res.end(`you sent ${req.headers['x-note']}`);
  });
  const out = [];
  const io = { stdout: (s) => out.push(s), stderr: (s) => out.push(s), readStdin: async () => '' };
  const opts = { header: ['X-Note: {{$env.ROBUST_SECRET}}'], verbose: true };
  await runRequestCommand('GET', url, opts, io);
  await runRequestCommand('GET', `${url}/go`, opts, io);
  assert.ok(!out.join('\n').includes('plain-looking-value'));
  assert.match(out.join('\n'), /not following the redirect/);
  assert.equal(leaked, false);
});

test('files that are not ours are never overwritten', async () => {
  const dir = await tempDir();
  const file = path.join(dir, 'package.json');
  await fs.writeFile(file, '{"name":"precious"}');
  await assert.rejects(L.exportToJson({}, file), /left unchanged/);
  assert.equal(await fs.readFile(file, 'utf8'), '{"name":"precious"}');

  await fs.mkdir(path.join(dir, 'collections'));
  await fs.writeFile(path.join(dir, 'collections', 'users.json'), '{ broken');
  const store = createAppStore({ dataDir: dir });
  await store.getState().load();
  assert.match(store.getState().status.text, /users\.json/);
  await new L.CollectionStore(dir).create('Users');
  assert.equal(await fs.readFile(path.join(dir, 'collections', 'users.json'), 'utf8'), '{ broken');
});

test('hand-edited data does not crash the TUI: bad history entries, duplicate request ids', async () => {
  const dir = await tempDir();
  await fs.writeFile(path.join(dir, 'history.json'), '[null,{"request":{}},5]');
  await fs.mkdir(path.join(dir, 'collections'));
  await fs.writeFile(
    path.join(dir, 'collections', 'a.json'),
    JSON.stringify({ name: 'A', requests: [null, { id: 'x', name: '1' }, { id: 'x', name: '2' }] })
  );
  const store = createAppStore({ dataDir: dir });
  await store.getState().load();
  assert.equal(store.getState().history.length, 0);
  const ids = store.getState().collections[0].requests.map((r) => r.id);
  assert.equal(ids.length, 2);
  assert.notEqual(ids[0], ids[1]);
});

test('Express: bodies sent with res.write are logged whole; an async logger may reject', async (t) => {
  const logs = [];
  const rejections = [];
  const onRejection = (err) => rejections.push(err);
  process.on('unhandledRejection', onRejection);
  t.after(() => process.off('unhandledRejection', onRejection));
  t.mock.method(console, 'error', () => {});
  const app = express();
  app.use('/a', expressDebugger({ logger: (x) => void logs.push(x) }), (_, res) => {
    res.write('one ');
    res.write(Buffer.from('two '));
    res.end('three');
  });
  app.use('/big', expressDebugger({ maxBodySize: 5, logger: (x) => void logs.push(x) }), (_, res) => {
    res.write('1234');
    res.end('5678');
  });
  app.use('/b', expressDebugger({ logger: async () => { throw new Error('no'); } }), (_, res) => res.end('x'));
  const url = await serve(t, app);
  assert.equal(await (await fetch(`${url}/a`)).text(), 'one two three');
  assert.equal(await (await fetch(`${url}/big`)).text(), '12345678');
  await fetch(`${url}/b`);
  await delay(50);
  assert.equal(logs[0].response.body, 'one two three');
  assert.equal(logs[1].response.body, '[BODY TOO LARGE - 8 bytes]');
  assert.equal(rejections.length, 0);
});

test('axios: the logged URL is the one requested', async (t) => {
  const seen = [];
  const url = await serve(t, (req, res) => {
    seen.push(req.url);
    res.end('{}');
  });
  const logged = [];
  const client = createDebugAxios(axios.create({ baseURL: url }), { logger: (x) => void logged.push(x.request.url) });
  await client.get('/q', { params: { ids: [1, 2] } });
  await client.get('/q', { params: new URLSearchParams({ a: '1' }) });
  const decode = (u) => decodeURIComponent(u.replace(url, ''));
  assert.deepEqual(logged.map(decode), seen.map(decode));
});

test('TUI: a sending request can be cancelled', async () => {
  const fetch = (_, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const store = await requestStore('http://x', { fetch });
  const sending = store.getState().send();
  await delay(20);
  store.getState().cancelSend();
  await sending;
  assert.equal(store.getState().sending, false);
  assert.match(store.getState().status.text, /cancelled/);
});

test('TUI: a request saved with [REDACTED] is not sent', async () => {
  let calls = 0;
  const fetch = async () => (calls++, new Response('ok'));
  const store = await requestStore('http://x', { fetch }, { headers: { authorization: '[REDACTED]' } });
  await store.getState().send();
  assert.equal(calls, 0);
  assert.match(store.getState().status.text, /REDACTED/);
});

test('TUI: the selected history entry stays selected when a request finishes', async () => {
  let release;
  const store = await requestStore('http://x', { fetch: () => new Promise((r) => (release = () => r(new Response('ok')))) });
  const log = (url) => ({
    request: { method: 'GET', url, headers: {} },
    response: { status: 200, statusText: 'OK', headers: {} },
    duration: 1,
    timestamp: new Date().toISOString(),
  });
  store.setState({ history: [log('http://one'), log('http://two')] });
  const sending = store.getState().send();
  await delay(20);
  store.getState().setCursor(4);
  assert.equal(store.getState().selected().entry.request.url, 'http://two');
  release();
  await sending;
  assert.equal(store.getState().selected().entry.request.url, 'http://two');
});

test('TUI: a response with 300,000 lines can be shown', async () => {
  const store = await requestStore('http://x');
  const body = Array.from({ length: 300_000 }, (_, i) => i);
  store.setState({
    results: {
      'c/r': { request: { method: 'GET', url: 'http://x', headers: {} }, response: { status: 200, statusText: 'OK', headers: {}, body }, duration: 1, timestamp: new Date().toISOString() },
    },
  });
  assert.ok(inspectorLines(store.getState(), 'response').lines.length > 300_000);
});
