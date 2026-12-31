import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as L from '../dist/index.js';
import { parseRetry, backoff } from '../dist/core/retry.js';
import { runCollectionCommand } from '../dist/commands.js';
import { tempDir } from './helpers.js';

async function serve(t, handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.setHeader('content-type', 'application/json');
      handler(req, res, seen.length);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${server.address().port}`, seen };
}
const req = (name, r = {}) => ({ id: name, name, method: 'GET', headers: {}, ...r });
const items = (...requests) => requests.map((request) => ({ collection: { id: 'c', name: 'c', requests }, request }));

async function cli(t, requests, opts, files = {}) {
  const dir = await tempDir();
  await new L.CollectionStore(dir).save({ id: 'c', name: 'My API', requests });
  for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(dir, name), text);
  const out = [];
  const err = [];
  const options = Object.fromEntries(Object.entries(opts).map(([k, v]) => [k, typeof v === 'string' ? v.replace('DIR', dir) : v]));
  const code = await runCollectionCommand('c', { dir, ...options }, { stdout: (s) => out.push(s), stderr: (s) => err.push(s) });
  return { code, out: out.join('\n'), err: err.join('\n'), dir };
}

test('retry plans are parsed strictly', () => {
  assert.deepEqual(parseRetry('10 every 2s'), { times: 10, delay: 2000 });
  assert.deepEqual(parseRetry(' 3 times every 0.5s '), { times: 3, delay: 500 });
  assert.deepEqual(parseRetry('5'), { times: 5, delay: 1000 });
  assert.deepEqual(parseRetry('2 every 1m'), { times: 2, delay: 60000 });
  for (const bad of ['', 'x', '0', '1001', '5 every', '5 every 2h', '5 every 11m', '-1', '5 every -1s', '9999999']) assert.throws(() => parseRetry(bad), /Invalid retry/, bad);
  const log = (headers) => ({ response: { headers } });
  assert.equal(backoff(log({ 'Retry-After': '3' }), 1), 3000);
  assert.equal(backoff(log({ 'retry-after': '99999' }), 1), 60000);
  assert.equal(backoff(log({ 'retry-after': 'Wed, 01 Jan 2020 00:00:00 GMT' }), 1), 0);
  assert.deepEqual([1, 2, 3, 10].map((n) => backoff(log({ 'retry-after': 'soon' }), n)), [1000, 2000, 4000, 30000]);
});

test('retry waits until the checks pass, and saves the last response only', async (t) => {
  const api = await serve(t, (_req, res, n) => res.end(JSON.stringify({ state: n < 3 ? 'running' : 'done', result: `r${n}` })));
  const poll = req('Job', { method: 'POST', url: api.url, retry: '5 every 5ms', checks: ['json.state == "done"'], save: { result: 'json.result' } });
  const [job, use] = await L.runRequests(items(poll, req('Use', { url: `${api.url}/{{result}}`, checks: ['status == 200'] })));
  assert.ok(job.ok && use.ok);
  assert.equal(job.attempts, 3);
  assert.equal(api.seen[3].url, '/r3');

  const [never] = await L.runRequests(items(req('Never', { url: api.url, retry: '3 every 1ms', checks: ['json.state == "x"'] })));
  assert.deepEqual([never.ok, never.attempts, never.checks[0].message], [false, 3, 'got "done"']);
  const before = api.seen.length;
  const [invalid] = await L.runRequests(items(req('Bad', { url: api.url, retry: 'often' })));
  assert.match(invalid.error, /Invalid retry/);
  assert.equal(api.seen.length, before, 'nothing sent');
});

test('--retry repeats only what is safe, and only for passing trouble', async (t) => {
  const run = async (status, method, retry = 3) => {
    const api = await serve(t, (_req, res, n) => {
      if (n < 3) res.statusCode = status;
      res.end('{}');
    });
    const [result] = await L.runRequests(items(req('A', { url: api.url, method })), { retry, retryDelay: 1 });
    return [result.ok, api.seen.length];
  };
  assert.deepEqual(await run(503, 'GET'), [true, 3]);
  assert.deepEqual(await run(429, 'PUT'), [true, 3]);
  assert.deepEqual(await run(503, 'GET', 1), [false, 2]);
  assert.deepEqual(await run(503, 'POST'), [false, 1]);
  assert.deepEqual(await run(404, 'GET'), [false, 1]);
  assert.deepEqual(await run(500, 'GET'), [false, 1]);
  const [down] = await L.runRequests(items(req('Down', { url: 'http://127.0.0.1:1' })), { retry: 2, retryDelay: 1 });
  assert.equal(down.attempts, 3);
  // What isn't allowed is not sent again.
  assert.match((await cli(t, [req('A', { url: 'http://127.0.0.1:1' })], { retry: 'x' })).err, /invalid --retry/);
});

test('data rows: CSV and JSON', () => {
  const p = L.parseDataRows;
  assert.deepEqual(p('\ufeffname,note\r\nAda,"a, ""b""\nc"\r\nBob,\r\n'), [{ name: 'Ada', note: 'a, "b"\nc' }, { name: 'Bob', note: '' }]);
  assert.deepEqual(p('a;b\n1;2,5\n\n3;4'), [{ a: '1', b: '2,5' }, { a: '3', b: '4' }]);
  assert.deepEqual(p('a\tb\n1\t2'), [{ a: '1', b: '2' }]);
  assert.deepEqual(p('a,b\n1,'), [{ a: '1', b: '' }]);
  assert.deepEqual(p('a\n""\n'), [{ a: '' }]);
  assert.deepEqual(p('[{"id":9007199254740993,"o":{"x":1},"n":null,"b":true}]'), [{ id: '9007199254740993', o: '{"x":1}', n: 'null', b: 'true' }]);
  const row = p('__proto__,a\nx,y')[0];
  assert.ok(Object.hasOwn(row, '__proto__') && ({}).x === undefined);
  for (const [text, message] of [
    ['', /no rows/], ['a,b', /no rows/], ['a,b\n1', /line 2 has 1 value/], ['a,a\n1,2', /twice/], ['a,\n1,2', /no name/],
    ['a\n"x', /line 2: a quote is never closed/], ['a\n"x"y', /after a closing quote/], ['a,b\n"1\n2",3\n4', /line 4 has/],
    ['{"a":1}', /list of objects/], ['[1]', /item 1/], ['[]', /no rows/],
  ]) assert.throws(() => p(text), message, JSON.stringify(text));
  // Linear on hostile input.
  const start = performance.now();
  try { p('a\n' + '"'.repeat(1_000_000)); } catch { /* unclosed */ }
  try { p('"a"'.repeat(300_000)); } catch { /* invalid */ }
  p('a\n' + 'x\n'.repeat(90_000));
  assert.ok(performance.now() - start < 3000, `${performance.now() - start}ms`);
});

test('--data runs once per row, each afresh', async (t) => {
  const api = await serve(t, (r, res) => {
    res.setHeader('set-cookie', `s=${encodeURIComponent(r.url)}; Path=/`);
    res.end(JSON.stringify({ echo: r.headers['x-password'] ?? null, url: r.url }));
  });
  const requests = [
    req('Login', { url: `${api.url}/login/{{user}}`, headers: { 'X-Password': '{{password}}' }, checks: ['json.echo == "nope"'] }),
    req('Me', { url: `${api.url}/me/{{user}}` }),
  ];
  const r = await cli(t, requests, { data: 'DIR/users.csv', junit: 'DIR/out/report.xml', output: 'DIR/log.json' }, { 'users.csv': 'user,password,full name\nada,ada-pass-word,A\nbob,bob-pass-word,B\n' });
  assert.equal(r.code, 1);
  assert.match(r.out, /Row 1 of 2[\s\S]*Row 2 of 2[\s\S]*2 passed, 2 failed/);
  assert.match(r.err, /full name/);
  assert.deepEqual(api.seen.map((s) => s.url), ['/login/ada', '/me/ada', '/login/bob', '/me/bob']);
  assert.equal(api.seen[2].headers.cookie, undefined, 'no cookies from the row before');
  assert.ok(api.seen[3].headers.cookie.includes('bob'));
  const report = await fs.readFile(path.join(r.dir, 'out/report.xml'), 'utf8');
  const log = await fs.readFile(path.join(r.dir, 'log.json'), 'utf8');
  for (const text of [r.out, report, log]) assert.ok(!/(ada|bob)-pass-word/.test(text), text);
  assert.match(report, /<testsuite name="My API \[row 2\]" tests="2" failures="1"/);
  assert.match((await cli(t, requests, { data: 'DIR/none.csv' })).err, /none.csv: no such file/);
});

test('permissions are judged for every row before anything is sent', async (t) => {
  process.env.RO_KEY = 'ro-key-value';
  const api = await serve(t, (_r, res) => res.end('{}'));
  const list = items(req('A', { url: '{{host}}/', headers: { 'X-A': '{{$env.RO_KEY}}' } }));
  const data = [{ host: api.url }, { host: 'http://evil.test' }];
  await assert.rejects(L.runRequests(list, { data, allowEnv: [`RO_KEY@${api.url}`] }), (e) => e instanceof L.RunBlockedError && e.message.includes('http://evil.test'));
  assert.equal(api.seen.length, 0);
  assert.ok((await L.runRequests(list, { data: [data[0]], allowEnv: [`RO_KEY@${api.url}`] }))[0].ok);
  // A value of a row is never a template itself.
  const [r] = await L.runRequests(items(req('A', { url: api.url, headers: { 'X-A': '{{v}}' } })), { data: [{ v: '{{$env.RO_KEY}}' }] });
  assert.equal(r.log.request.headers['X-A'], '{{$env.RO_KEY}}');
  const many = Array.from({ length: 500 }, (_, i) => ({ file: `../f${i}` }));
  await assert.rejects(L.runRequests(items(req('U', { method: 'POST', url: api.url, form: ['f=@{{file}}'] })), { data: many }), (e) => e.problems.length < 40);
});

test('JUnit reports are valid XML, whatever is in them', async (t) => {
  const evil = ']]></failure><x a="1">&\u0000\u001b[2J\ud800\uffff\n::error::';
  const api = await serve(t, (_r, res) => res.end(JSON.stringify({ v: evil })));
  const r = await cli(t, [
    req('ok', { url: api.url, folder: 'Us.ers/Admin' }),
    { ...req(evil, { url: api.url, checks: ['json.v == 1', 'status == 201'] }), id: 'b' },
    req('later', { url: api.url }),
  ], { bail: true, junit: 'DIR/r.xml' });
  assert.equal(r.code, 1);
  const xml = await fs.readFile(path.join(r.dir, 'r.xml'), 'utf8');
  assert.match(xml, /<testsuites tests="3" failures="1" errors="0" skipped="1"/);
  assert.match(xml, /classname="My API\.Us ers\.Admin"/);
  assert.match(xml, /<skipped\/>/);
  assert.match(xml, /status == 201: got 200/);
  // eslint-disable-next-line no-control-regex
  assert.ok(!/[\u0000-\u0008\u000b-\u001f\ufffe\uffff]/.test(xml) && xml.isWellFormed() && !xml.includes('<x'));
  assert.equal((xml.match(/<failure /g) ?? []).length, (xml.match(/<\/failure>/g) ?? []).length);
});
