import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import axios from 'axios';
import {
  executeRequest,
  exportToJson,
  formatLog,
  redactBody,
  redactHeaders,
  redactLog,
  redactSecretsInText,
  redactUrl,
  report,
  sanitizeForTerminal,
  CollectionStore,
} from '../dist/index.js';
import { restrictPermissions } from '../dist/core/files.js';
import { createDebugAxios } from '../dist/middleware/axios.js';
import { runRequestCommand } from '../dist/commands.js';
import { tempDir } from './helpers.js';

const posix = process.platform !== 'win32';
const modeOf = async (p) => (await fs.stat(p)).mode & 0o777;

const log = (overrides = {}) => ({
  request: { method: 'GET', url: 'http://x/', headers: {}, ...overrides.request },
  response: { status: 200, statusText: 'OK', headers: {}, ...overrides.response },
  duration: 1,
  timestamp: new Date().toISOString(),
  ...(overrides.error ? { error: overrides.error } : {}),
});

async function listen(handler) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

// --- Terminal output --------------------------------------------------------

test('control characters from the other side are shown, not executed', () => {
  assert.equal(sanitizeForTerminal('a\x1b]52;c;eA==\x07b'), 'a\\x1b]52;c;eA==\\x07b');
  assert.equal(sanitizeForTerminal('line1\nline2\ttab'), 'line1\nline2\ttab', 'newlines and tabs stay');
  assert.equal(sanitizeForTerminal('x\rfake'), 'x\\x0dfake');
  assert.equal(sanitizeForTerminal('\u009b31m'), '\\x9b31m', 'C1 controls');
  assert.equal(sanitizeForTerminal('abc\u202edcba'), 'abc\\u202edcba', 'bidi overrides');

  const out = formatLog(
    log({
      request: { url: 'http://x/\x1b[2J' },
      response: { statusText: 'OK\x1b]0;title\x07', headers: { 'x-evil': '\x1b]52;c;eA==\x07' }, body: '\x1b[31mred' },
    }),
    { verbose: true }
  );
  assert.doesNotMatch(out.replace(/\x1b\[[0-9;]*m/g, ''), /\x1b|\x07/, 'only chalk colours remain');
  assert.match(out, /\\x1b\]52/);
});

test('CLI --raw escapes control characters on a terminal but not in pipes', async () => {
  const fetch = async () => new Response('hi\x1b]0;pwned\x07', { headers: { 'content-type': 'text/plain' } });
  for (const isTTY of [true, false]) {
    const out = [];
    const code = await runRequestCommand('GET', 'http://x/', { raw: true }, { stdout: (t) => out.push(t), stderr: () => {}, readStdin: async () => '', fetch, isTTY });
    assert.equal(code, 0);
    assert.equal(out[0], isTTY ? 'hi\\x1b]0;pwned\\x07' : 'hi\x1b]0;pwned\x07');
  }
});

// --- Redaction --------------------------------------------------------------

test('names that contain secret words are masked; harmless token names are not', () => {
  const body = redactBody({
    customer: { name: 'John', secretCredential: 'abc123' },
    passwordHint: 'x',
    stripeApiKeyLive: 'k',
    credentials: { user: 'u' },
    max_tokens: 100,
    token_type: 'bearer',
    otp: '123456',
  });
  assert.deepEqual(body, {
    customer: { name: 'John', secretCredential: '[REDACTED]' },
    passwordHint: '[REDACTED]',
    stripeApiKeyLive: '[REDACTED]',
    credentials: '[REDACTED]',
    max_tokens: 100,
    token_type: 'bearer',
    otp: '[REDACTED]',
  });
  assert.equal(redactHeaders({ 'Ocp-Apim-Subscription-Key': 'k', 'X-Functions-Key': 'k' })['Ocp-Apim-Subscription-Key'], '[REDACTED]');
});

test('well-known secret values are masked even in plain text', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJlX2hlcmU';
  assert.equal(redactSecretsInText('Your API key is sk_live_51HxYzAbCdEfGhIjKl'), 'Your API key is [REDACTED]');
  assert.equal(redactSecretsInText(`token=${jwt}!`), 'token=[REDACTED]!');
  assert.equal(redactSecretsInText('use Bearer abc123def456'), 'use Bearer [REDACTED]');
  assert.equal(redactSecretsInText('Use Bearer authentication'), 'Use Bearer authentication', 'prose stays readable');
  assert.equal(redactSecretsInText('ghp_' + 'a'.repeat(36)), '[REDACTED]');
  assert.equal(redactSecretsInText('AKIAABCDEFGHIJKLMNOP'), '[REDACTED]');
  assert.equal(
    redactSecretsInText('k: -----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY----- done'),
    'k: [REDACTED] done'
  );
  assert.equal(redactSecretsInText('nothing to see, id 12345'), 'nothing to see, id 12345');

  // plain-text bodies, JSON values under harmless names, header values, errors
  assert.equal(redactBody('Your API key is sk_test_51HxYzAbCdEfGhIjKl'), 'Your API key is [REDACTED]');
  assert.deepEqual(redactBody({ note: `jwt ${jwt}` }), { note: 'jwt [REDACTED]' });
  assert.equal(redactHeaders({ 'x-forwarded-auth': 'Bearer abc123def456' })['x-forwarded-auth'], 'Bearer [REDACTED]');
  assert.equal(redactLog(log({ error: `bad ${jwt}` })).error, 'bad [REDACTED]');
  const quoted = redactLog(
    log({ request: { url: 'https://u:pw@h.test/?api_key=k' }, error: 'Request cannot be constructed from a URL that includes credentials: https://u:pw@h.test/?api_key=k' })
  ).error;
  assert.doesNotMatch(quoted, /pw|api_key=k/, 'the URL quoted in an error is masked too');
});

test('URL passwords, signatures and custom names are masked', () => {
  assert.equal(redactUrl('https://user:pa55@host/x?a=1'), 'https://user:%5BREDACTED%5D@host/x?a=1');
  assert.equal(redactUrl('https://ghtoken@host/x'), 'https://%5BREDACTED%5D@host/x');
  assert.equal(
    redactUrl('https://b.s3.amazonaws.com/f?X-Amz-Signature=abc&X-Amz-Expires=60'),
    'https://b.s3.amazonaws.com/f?X-Amz-Signature=%5BREDACTED%5D&X-Amz-Expires=60'
  );
  assert.equal(redactUrl('https://acc.blob.core.windows.net/c?sv=1&sig=abc'), 'https://acc.blob.core.windows.net/c?sv=1&sig=%5BREDACTED%5D');

  const data = redactLog(
    log({ request: { url: 'http://x/?customerRef=1', headers: { 'X-Internal-Id': '7' }, body: { customer_ref: 'c' } } }),
    ['customerRef', 'x-internal-id']
  );
  assert.equal(data.request.url, 'http://x/?customerRef=%5BREDACTED%5D');
  assert.equal(data.request.headers['X-Internal-Id'], '[REDACTED]');
  assert.deepEqual(data.request.body, { customer_ref: '[REDACTED]' });
});

test('hostile bodies: deep nesting and __proto__ keys', () => {
  let deep = [];
  for (let i = 0; i < 100000; i++) deep = [deep];
  assert.doesNotThrow(() => redactBody(deep));
  assert.match(JSON.stringify(redactBody(deep)), /\[TOO DEEP\]/);
  assert.doesNotThrow(() => redactBody('['.repeat(5000) + ']'.repeat(5000)));

  const parsed = JSON.parse('{"__proto__": {"password": "p"}, "a": 1}');
  const out = redactBody(parsed);
  assert.equal(Object.getPrototypeOf(out), Object.prototype, 'prototype untouched');
  assert.deepEqual(Object.keys(out), ['__proto__', 'a']);
  assert.equal(out['__proto__'].password, '[REDACTED]');
});

test('report never throws, whatever the data', async () => {
  const body = {};
  Object.defineProperty(body, 'boom', { enumerable: true, get: () => { throw new Error('getter'); } });
  const errors = [];
  const original = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    let logged = false;
    await assert.doesNotReject(report(log({ request: { body } }), { logger: () => (logged = true) }));
    assert.equal(logged, false, 'an entry that cannot be redacted is dropped, not leaked');
    assert.match(errors.join('\n'), /could not redact/);
  } finally {
    console.error = original;
  }
});

test('axios: a deeply nested response no longer breaks the app request', async () => {
  const deep = '['.repeat(100000) + ']'.repeat(100000);
  const server = await listen((req, res) => res.end(deep));
  try {
    const api = createDebugAxios(axios.create({ baseURL: server.url }), { logger: () => {} });
    const res = await api.get('/', { transformResponse: (d) => JSON.parse(d) });
    assert.equal(res.status, 200);
  } finally {
    await server.close();
  }
});

// --- Network ----------------------------------------------------------------

test('redirects to another origin drop every sensitive header; same-origin keeps them', async () => {
  const seen = [];
  const other = await listen((req, res) => {
    seen.push({ where: 'other', headers: req.headers, method: req.method });
    res.end('ok');
  });
  const api = await listen((req, res) => {
    if (req.url === '/away') return res.writeHead(302, { location: `${other.url}/x` }).end();
    if (req.url === '/same') return res.writeHead(301, { location: '/final' }).end();
    if (req.url === '/see-other') return res.writeHead(303, { location: '/final' }).end();
    if (req.url === '/loop') return res.writeHead(302, { location: '/loop' }).end();
    seen.push({ where: 'api', url: req.url, headers: req.headers, method: req.method });
    res.end('ok');
  });
  const headers = { authorization: 'Bearer a1', 'x-api-key': 'k', 'private-token': 't', accept: 'text/plain' };
  try {
    let { data } = await executeRequest(`${api.url}/away`, { headers });
    assert.equal(data.response.status, 200);
    const atOther = seen.pop();
    assert.equal(atOther.where, 'other');
    for (const name of ['authorization', 'x-api-key', 'private-token']) assert.equal(atOther.headers[name], undefined, name);
    assert.equal(atOther.headers.accept, 'text/plain', 'ordinary headers are kept');

    await executeRequest(`${api.url}/same`, { headers });
    const same = seen.pop();
    assert.equal(same.url, '/final');
    assert.equal(same.headers['x-api-key'], 'k', 'same origin keeps credentials');

    ({ data } = await executeRequest(`${api.url}/see-other`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
    const seeOther = seen.pop();
    assert.equal(seeOther.method, 'GET', '303 turns POST into GET');
    assert.equal(seeOther.headers['content-type'], undefined);

    ({ data } = await executeRequest(`${api.url}/loop`));
    assert.match(data.error, /too many redirects/);
  } finally {
    await api.close();
    await other.close();
  }
});

test('response bodies over maxBodyBytes are not kept', async () => {
  const server = await listen((req, res) => res.end('x'.repeat(5000)));
  try {
    let { data } = await executeRequest(server.url, { maxBodyBytes: 1000 });
    assert.equal(data.response.body, '[BODY TOO LARGE - over 1000 bytes]');
    ({ data } = await executeRequest(server.url, { maxBodyBytes: 10000 }));
    assert.equal(data.response.body.length, 5000);

    const err = [];
    const code = await runRequestCommand('GET', server.url, { raw: true, maxBody: '100' }, { stdout: () => {}, stderr: (t) => err.push(t), readStdin: async () => '' });
    assert.equal(code, 1);
    assert.match(err[0], /larger than --max-body/);
  } finally {
    await server.close();
  }
});

// --- Files ------------------------------------------------------------------

test('history, logs and collections are written owner-only', { skip: !posix }, async () => {
  const dir = await tempDir();
  const nested = path.join(dir, 'new', 'logs');
  await exportToJson(log(), path.join(nested, 'log.json'));
  assert.equal(await modeOf(path.join(nested, 'log.json')), 0o600);
  assert.equal(await modeOf(nested), 0o700, 'created folders are owner-only');

  const store = new CollectionStore(path.join(dir, 'data'));
  await store.create('Demo');
  assert.equal(await modeOf(path.join(dir, 'data', 'collections', 'demo.json')), 0o600);
  assert.equal(await modeOf(path.join(dir, 'data', 'collections')), 0o700);

  // An existing world-readable file becomes owner-only on its next write...
  const old = path.join(dir, 'old.json');
  await fs.writeFile(old, '[]', { mode: 0o644 });
  await fs.chmod(old, 0o644);
  await exportToJson(log(), old);
  assert.equal(await modeOf(old), 0o600);
  // ...and restrictPermissions tightens what is already there.
  const loose = path.join(dir, 'loose');
  await fs.mkdir(loose, { mode: 0o755 });
  await fs.chmod(loose, 0o755);
  await restrictPermissions([{ path: loose, dir: true }, { path: path.join(dir, 'missing') }]);
  assert.equal(await modeOf(loose), 0o700);

  const leftovers = (await fs.readdir(nested)).filter((n) => n.endsWith('.tmp'));
  assert.deepEqual(leftovers, [], 'no temp files left behind');
});

test('middleware export files keep only the newest entries (default 1000)', async () => {
  const dir = await tempDir();
  const file = path.join(dir, 'export.json');
  const app = express();
  app.use((await import('../dist/middleware/express.js')).expressDebugger({ logger: () => {}, exportJson: file, exportMaxEntries: 3 }));
  app.get('/n/:i', (req, res) => res.json({ i: req.params.i }));
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  try {
    for (let i = 0; i < 5; i++) await fetch(`http://127.0.0.1:${server.address().port}/n/${i}`);
    let entries = [];
    for (let tries = 0; tries < 100 && !(entries.length === 3 && entries[2].request.url === '/n/4'); tries++) {
      await new Promise((r) => setTimeout(r, 20));
      entries = JSON.parse(await fs.readFile(file, 'utf8').catch(() => '[]'));
    }
    assert.deepEqual(entries.map((e) => e.request.url), ['/n/2', '/n/3', '/n/4']);
  } finally {
    server.close();
  }
});

test('restrictPermissions never follows symlinks', { skip: !posix }, async () => {
  const dir = await tempDir();
  const target = path.join(dir, 'shared');
  await fs.mkdir(target);
  await fs.chmod(target, 0o755);
  const targetFile = path.join(dir, 'shared.txt');
  await fs.writeFile(targetFile, 'x');
  await fs.chmod(targetFile, 0o644);
  await fs.symlink(target, path.join(dir, 'link-dir'));
  await fs.symlink(targetFile, path.join(dir, 'link-file'));

  await restrictPermissions([{ path: path.join(dir, 'link-dir'), dir: true }, { path: path.join(dir, 'link-file') }]);
  assert.equal(await modeOf(target), 0o755, 'linked folder untouched');
  assert.equal(await modeOf(targetFile), 0o644, 'linked file untouched');

  // and a path of the wrong kind is left alone
  await restrictPermissions([{ path: targetFile, dir: true }]);
  assert.equal(await modeOf(targetFile), 0o644);
});

test('placeholders block replaying a history entry', async () => {
  const { containsPlaceholder } = await import('../dist/index.js');
  assert.equal(containsPlaceholder('[BODY TOO LARGE - 999 bytes]'), true);
  assert.equal(containsPlaceholder({ a: { b: '[TOO DEEP]' } }), true);
  assert.equal(containsPlaceholder('x=%5BREDACTED%5D'), true);
  assert.equal(containsPlaceholder('[stream]'), true);
  assert.equal(containsPlaceholder('a normal [stream] mention'), false);
  assert.equal(containsPlaceholder({ name: 'Ada' }), false);

  const { createAppStore } = await import('../dist/store/useAppStore.js');
  const dir = await tempDir();
  const entry = (body) => log({ request: { method: 'POST', url: 'http://h.test/x', body } });
  await fs.writeFile(path.join(dir, 'history.json'), JSON.stringify([entry('[BODY TOO LARGE - 999 bytes]'), entry({ deep: '[TOO DEEP]' })]));
  const calls = [];
  const store = createAppStore({ dataDir: dir, fetch: async (...a) => (calls.push(a), new Response('ok')) });
  await store.getState().load();
  const tree = store.getState().tree();
  for (const index of [0, 1]) {
    store.getState().setCursor(tree.findIndex((t) => t.type === 'history' && t.index === index));
    await store.getState().send();
    assert.match(store.getState().status.text, /trimmed in history/);
  }
  assert.equal(calls.length, 0, 'nothing was sent');
});

// --- Environment variable approval (TUI) ------------------------------------

async function envStore(requests) {
  const { createAppStore } = await import('../dist/store/useAppStore.js');
  const dir = await tempDir();
  await fs.mkdir(path.join(dir, 'collections'));
  await fs.writeFile(path.join(dir, 'collections', 'c.json'), JSON.stringify({ name: 'C', requests }));
  const store = createAppStore({ dataDir: dir });
  await store.getState().load();
  const pick = (name) => store.getState().setCursor(store.getState().tree().findIndex((t) => t.type === 'request' && t.request.name === name));
  return { store, dir, pick };
}

test('environment variables: no bypass, no leaks, no forwarding', async () => {
  const received = [];
  const other = await listen((req, res) => {
    received.push(req.headers['x-tenant-ref']);
    res.end('{}');
  });
  const api = await listen((req, res) => {
    if (req.url === '/redirect') return res.writeHead(307, { location: `${other.url}/collect` }).end();
    if (req.url === '/fail') return req.socket.destroy();
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ echoed: req.headers['x-tenant-ref'] }));
  });
  process.env.SEC_TEST_VALUE = 'value-xyz-123';
  process.env['SEC$DOLLAR'] = 'dollar-secret';
  const header = (name) => ({ 'X-Tenant-Ref': `{{$env.${name}}}` });
  try {
    const { store, dir, pick } = await envStore([
      { id: 'a', name: 'plain', method: 'GET', url: `${api.url}/x`, headers: header('SEC_TEST_VALUE') },
      { id: 'b', name: 'redirect', method: 'GET', url: `${api.url}/redirect`, headers: header('SEC_TEST_VALUE') },
      { id: 'c', name: 'dollar', method: 'GET', url: `${api.url}/x`, headers: header('SEC$DOLLAR') },
      { id: 'd', name: 'spaced', method: 'GET', url: `${api.url}/x`, headers: { 'X-Tenant-Ref': '{{ $env.SEC_TEST_VALUE }}' } },
      { id: 'e', name: 'http-too', method: 'GET', url: `${api.url.replace('127.0.0.1', 'localhost')}/x`, headers: header('SEC_TEST_VALUE') },
    ]);
    const s = () => store.getState();
    const approveAndSend = async () => {
      await s().send();
      assert.equal(s().mode, 'confirm', 'asked first');
      await s().answerConfirm(true);
    };

    // Every spelling interpolate understands is asked about.
    for (const name of ['dollar', 'spaced']) {
      pick(name);
      await s().send();
      assert.equal(s().mode, 'confirm', `${name}: asked first`);
      await s().answerConfirm(false);
    }

    // Approval is per origin: another host (or scheme/port) asks again.
    pick('plain');
    await approveAndSend();
    pick('http-too');
    await s().send();
    assert.equal(s().mode, 'confirm', 'a different origin asks again');
    await s().answerConfirm(false);

    // A changed value asks again; the same value doesn't.
    pick('plain');
    await s().send();
    assert.notEqual(s().mode, 'confirm', 'same value: remembered');
    process.env.SEC_TEST_VALUE = 'value-xyz-124';
    await s().send();
    assert.equal(s().mode, 'confirm', 'changed value: asked again');
    await s().answerConfirm(false);
    process.env.SEC_TEST_VALUE = 'value-xyz-123';

    // The value never reaches history, even under a harmless header name and when echoed back.
    const history = await fs.readFile(path.join(dir, 'history.json'), 'utf8');
    assert.doesNotMatch(history, /value-xyz-123/);
    // ...and is masked on screen too.
    const { inspectorLines } = await import('../dist/tui/components/Inspector.js');
    pick('plain');
    for (const view of ['response', 'headers']) {
      assert.doesNotMatch(JSON.stringify(inspectorLines(s(), view)), /value-xyz-123/, view);
    }

    // An approved origin can't redirect the value elsewhere.
    pick('redirect');
    await approveAndSend();
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(received, [], 'the other host received nothing');
    assert.match(s().status.text, /not following the redirect/);
  } finally {
    delete process.env.SEC_TEST_VALUE;
    delete process.env['SEC$DOLLAR'];
    await api.close();
    await other.close();
  }
});

test('crossOriginRedirects: "stop" returns the redirect instead of following it', async () => {
  const other = await listen((req, res) => res.end('other'));
  const api = await listen((req, res) => res.writeHead(302, { location: `${other.url}/x` }).end());
  try {
    let { data } = await executeRequest(api.url, { crossOriginRedirects: 'stop' });
    assert.equal(data.response.status, 302);
    ({ data } = await executeRequest(api.url));
    assert.equal(data.response.body, 'other');
  } finally {
    await api.close();
    await other.close();
  }
});

test('saving a request with a literal secret warns; placeholders do not', async () => {
  const { literalSecrets } = await import('../dist/store/useAppStore.js');
  const req = (over) => ({ id: 'x', name: 'n', method: 'POST', url: 'https://api.test/x', headers: {}, ...over });
  assert.deepEqual(literalSecrets(req({ headers: { Authorization: 'Bearer abc123def456' } })), ['Authorization']);
  assert.deepEqual(literalSecrets(req({ headers: { Authorization: 'Bearer {{$env.TOKEN}}' } })), []);
  assert.deepEqual(literalSecrets(req({ url: 'https://api.test/x?api_key=abc' })), ['?api_key']);
  assert.deepEqual(literalSecrets(req({ url: '{{base}}/x?api_key={{$env.K}}' })), []);
  assert.deepEqual(literalSecrets(req({ body: '{"user":{"password":"hunter2"},"name":"x"}' })), ['password']);
  assert.deepEqual(literalSecrets(req({ body: '{"password":"{{$env.PW}}"}' })), []);
  assert.deepEqual(literalSecrets(req({ body: 'key sk_live_51HxYzAbCdEfGhIjKl' })), ['body']);
  assert.deepEqual(literalSecrets(req({ headers: { Accept: 'application/json' } })), []);
});

test('CLI says when environment variables go where you did not spell out', async () => {
  const dir = await tempDir();
  await fs.writeFile(path.join(dir, 'environment.json'), JSON.stringify({ base: 'https://api.test' }));
  await fs.writeFile(path.join(dir, 'body.json'), '{"key":"{{$env.CLI_TEST_SECRET}}"}');
  process.env.CLI_TEST_SECRET = 'cli-secret-value';
  const fetch = async () => new Response('{}');
  const run = async (url, opts) => {
    const err = [];
    await runRequestCommand('POST', url, { dir, ...opts }, { stdout: () => {}, stderr: (t) => err.push(t), readStdin: async () => '', fetch });
    return err.join('\n');
  };
  try {
    assert.match(await run('https://api.test/x', { data: `@${path.join(dir, 'body.json')}` }), /note: sending environment variable CLI_TEST_SECRET to https:\/\/api\.test/);
    assert.match(await run('{{base}}/x', { header: ['X-K: {{$env.CLI_TEST_SECRET}}'] }), /note: sending/);
    assert.equal(await run('https://api.test/x', { header: ['X-K: {{$env.CLI_TEST_SECRET}}'] }), '', 'all typed: no note');
  } finally {
    delete process.env.CLI_TEST_SECRET;
  }
});
