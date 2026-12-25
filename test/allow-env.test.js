import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import * as L from '../dist/index.js';
import { parseAllowEnv } from '../dist/core/runner.js';
import { runCollectionCommand } from '../dist/commands.js';
import { tempDir } from './helpers.js';

async function serve(t, handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    req.resume();
    seen.push(req.headers);
    res.setHeader('content-type', 'application/json');
    handler ? handler(req, res) : res.end('{"token":"issued-token","access_token":"issued-token"}');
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
const key = { 'X-A': '{{$env.LE_KEY}}' };

process.env.LE_KEY = 'le-key-value';
process.env.LE_HOST = 'http://127.0.0.1:1';

test('permissions are parsed strictly', () => {
  assert.deepEqual([...parseAllowEnv(['A', ' B@api.test ', 'B@http://localhost:3000', 'C@https://x.test:443/', '', 'D@d.test', 'D', 'D@e.test'])], [
    ['A', 'any'], ['B', new Set(['https://api.test', 'http://localhost:3000'])], ['C', new Set(['https://x.test'])], ['D', 'any'],
  ]);
  for (const bad of ['A@', '@api.test', 'A@https://api.test/path', 'A@*.test', 'A@ftp://api.test', 'A@u:p@api.test', 'A@api.test?x', 'A@api.test@evil.test', 'A@a b']) {
    assert.throws(() => parseAllowEnv([bad]), /invalid permission/, bad);
  }
});

test('a variable limited to a host goes nowhere else', async (t) => {
  const api = await serve(t);
  const evil = await serve(t);
  const allowEnv = [`LE_KEY@${api.url}`];
  const [ok] = await L.runRequests(items(req('A', { url: `${api.url}/x`, headers: key })), { allowEnv });
  assert.ok(ok.ok, ok.error);
  assert.equal(api.seen[0]['x-a'], 'le-key-value');

  const host = new URL(api.url).host;
  for (const url of [evil.url, `http://${host}@${new URL(evil.url).host}/`, api.url.replace('http:', 'https:'), `${evil.url}/?${api.url}`, api.url.replace('127.0.0.1', 'localhost'), 'http://$(id).test']) {
    await assert.rejects(L.runRequests(items(req('A', { url: api.url, headers: key }), req('B', { url, headers: key })), { allowEnv }), (e) => {
      assert.ok(e instanceof L.RunBlockedError, String(e));
      assert.ok(url.includes('$(') ? /--allow-env LE_KEY$/.test(e.message) : /--allow-env LE_KEY@http/.test(e.message), e.message);
      return true;
    }, url);
  }
  assert.equal(api.seen.length, 1, 'nothing is sent at all');
  assert.equal(evil.seen.length, 0);

  // The host itself in a variable: compared with its value, shown without it.
  await assert.rejects(L.runRequests(items(req('A', { url: '{{$env.LE_HOST}}/', headers: key })), { allowEnv }), (e) => !e.message.includes('127.0.0.1:1') && e.message.includes('LE_HOST'));
  // The suggested option works as it is.
  const hint = await L.runRequests(items(req('A', { url: evil.url, headers: key }))).catch((e) => /--allow-env (\S+)/.exec(e.message)[1]);
  assert.ok((await L.runRequests(items(req('A', { url: evil.url, headers: key })), { allowEnv: [hint] }))[0].ok);
});

test('values made from a limited variable are limited too', async (t) => {
  let location;
  const api = await serve(t, (r, res) => (r.url === '/away' ? res.writeHead(307, { location }).end() : res.end(JSON.stringify({ token: 'issued-token', host: location }))));
  const evil = await serve(t);
  location = evil.url;
  const login = req('Login', { url: api.url, headers: key, save: { token: 'json.token', next: 'json.host' } });
  const use = (url, value = '{{token}}') => req('Use', { url, headers: { 'X-B': value } });
  const run = (allowEnv, ...list) => L.runRequests(items(...list), { allowEnv });
  const limited = [`LE_KEY@${api.url}`];

  assert.ok((await run(limited, login, use(api.url))).every((r) => r.ok));
  await assert.rejects(run(limited, login, use(evil.url)), /LE_KEY, or a value saved from its response, would be sent to/);
  await assert.rejects(run(limited, login, req('Copy', { url: api.url, headers: { 'X-B': '{{token}}' }, save: { copy: 'json.token' } }), use(evil.url, '{{copy}}')), /or a value saved/);
  await assert.rejects(run(limited, login, req('OAuth', { url: api.url, auth: `oauth2 ${evil.url}/t id:{{token}}` })), /or a value saved/);
  await assert.rejects(run(limited, login, use('{{next}}')), /or a value saved/);
  assert.ok((await run([...limited, `LE_KEY@${evil.url}`], login, use(evil.url))).every((r) => r.ok), 'both hosts allowed');
  evil.seen.length = 0;

  // A redirect, and a host that a response changes while running.
  assert.equal((await run(limited, login, use(`${api.url}/away`)))[1].log.response.status, 307);
  const [, moved] = await L.runRequests(items(login, use('{{next}}')), { allowEnv: limited, vars: { next: api.url } });
  assert.match(moved.error, /host comes from a response/);
  assert.equal(evil.seen.length, 0);

  // Without a limit, and for values that have nothing to do with it, nothing changes.
  assert.ok((await run(['LE_KEY'], login, use(evil.url))).every((r) => r.ok));
  assert.ok((await run(limited, req('Public', { url: api.url, save: { token: 'json.token' } }), use(evil.url), req('A', { url: api.url, headers: key }))).every((r) => r.ok));
});

test('oauth2 needs permission for the token server and the API', async (t) => {
  const auth = await serve(t);
  const api = await serve(t);
  const list = items(req('A', { url: api.url, auth: `oauth2 ${auth.url}/t id:{{$env.LE_KEY}}` }));
  for (const one of [auth, api]) {
    await assert.rejects(L.runRequests(list, { allowEnv: [`LE_KEY@${one.url}`] }), (e) => !e.message.includes(`@${one.url}`) && e.message.includes(`@${one === auth ? api.url : auth.url}`));
  }
  assert.equal(auth.seen.length + api.seen.length, 0);
  assert.ok((await L.runRequests(list, { allowEnv: [`LE_KEY@${auth.url}`, `LE_KEY@${api.url}`] }))[0].ok);
});

test('the command takes hosts, and explains mistakes', async (t) => {
  const api = await serve(t);
  const dir = await tempDir();
  await new L.CollectionStore(dir).save({ id: 'c', name: 'c', requests: [req('A', { url: api.url, headers: key })] });
  const run = async (...allowEnv) => {
    const out = [];
    const code = await runCollectionCommand('c', { dir, allowEnv }, { stdout: (s) => out.push(s), stderr: (s) => out.push(s) });
    return [code, out.join('\n')];
  };
  assert.equal((await run(`OTHER@x.test, LE_KEY@${api.url}`))[0], 0);
  const [code, text] = await run('LE_KEY@api.example.com');
  assert.equal(code, 1);
  assert.ok(text.includes(`would be sent to ${api.url}`), text);
  assert.match((await run('LE_KEY@api.example.com/v1'))[1], /invalid permission/);
});
