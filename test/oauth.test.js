import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import React from 'react';
import { render } from 'ink-testing-library';
import * as L from '../dist/index.js';
import { describeAuth, hasLiteralAuth, parseAuth } from '../dist/core/auth.js';
import { toCurl } from '../dist/core/curl.js';
import { runCollectionCommand } from '../dist/commands.js';
import { createAppStore } from '../dist/store/useAppStore.js';
import { App } from '../dist/tui/App.js';
import { tempDir, delay } from './helpers.js';

const SECRET = 'cl/ent s+cret';
const BASIC = `Basic ${Buffer.from('my-app:cl%2Fent+s%2Bcret').toString('base64')}`;

/** An API and a token server on their own ports. `answer` can replace the token server's reply. */
async function setup(t, answer) {
  const listen = async (handler) => {
    const seen = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const hit = { url: req.url, headers: req.headers, body: Object.fromEntries(new URLSearchParams(body)) };
        seen.push(hit);
        res.setHeader('content-type', 'application/json');
        handler(hit, res);
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    return { url: `http://127.0.0.1:${server.address().port}`, seen };
  };
  let n = 0;
  const auth = await listen((hit, res) => {
    if (answer) return answer(hit, res);
    if (hit.headers.authorization !== BASIC) return res.writeHead(401).end('{"error":"invalid_client"}');
    res.end(JSON.stringify({ access_token: `issued-token-${++n}`, token_type: 'bearer', expires_in: 3600 }));
  });
  const api = await listen((hit, res) => res.writeHead(hit.url === '/401' ? 401 : 200).end(JSON.stringify({ got: hit.headers.authorization ?? '', evil: auth.url })));
  return { auth, api, request: { url: `${auth.url}/token`, clientId: 'my-app', clientSecret: SECRET } };
}

const req = (name, r = {}) => ({ id: name, name, method: 'GET', url: '{{base}}/', headers: {}, ...r });

async function workspace(collection, vars) {
  const dir = await tempDir();
  await fs.writeFile(path.join(dir, 'environment.json'), JSON.stringify(vars));
  await new L.CollectionStore(dir).save({ id: 'api', name: 'API', ...collection });
  return dir;
}

async function run(dir, opts = {}) {
  const out = [];
  const code = await runCollectionCommand('api', { dir, ...opts }, { stdout: (s) => out.push(s), stderr: (s) => out.push(s), readStdin: async () => '' });
  return { code, text: out.join('\n').replace(/\x1b\[[0-9;]*m/g, '') };
}

test('oauth2 is parsed and shown without its secret', () => {
  assert.deepEqual(parseAuth('oauth2 {{ auth }}/token {{ id }}:{{$env.S}} read  write audience=https://api'), {
    type: 'oauth2', url: '{{auth}}/token', clientId: '{{id}}', clientSecret: '{{$env.S}}', scope: 'read write', audience: 'https://api',
  });
  for (const bad of ['oauth2', 'oauth2 https://a', 'oauth2 https://a id', 'oauth2 https://a id:', 'oauth2 https://a :s']) assert.throws(() => parseAuth(bad), /token URL/);
  assert.equal(describeAuth('oauth2 https://a/t id:hunter2 read'), 'oauth2 https://a/t id:[REDACTED] read');
  assert.ok(hasLiteralAuth('oauth2 https://a/t id:hunter2') && !hasLiteralAuth('oauth2 https://a/t id:{{$env.S}}'));
  const base = { method: 'GET', url: 'http://a/', headers: {}, auth: 'oauth2 https://a/t id:hunter2' };
  for (const redact of [true, false]) assert.match(toCurl(base, { redact, env: false }), /-H 'Authorization: Bearer '"\$ACCESS_TOKEN"$/);
  assert.equal(L.resolveRequest({ ...base, headers: { authorization: 'own' } }, {}).tokenRequest, undefined);
});

test('tokens are kept, renewed, and forgotten', async (t) => {
  const { auth, request } = await setup(t);
  const store = new L.TokenStore();
  assert.equal(await store.get({ ...request, scope: 'a b', audience: 'x' }), 'issued-token-1');
  assert.deepEqual(auth.seen[0].body, { grant_type: 'client_credentials', scope: 'a b', audience: 'x' });
  assert.equal(await store.get({ ...request, scope: 'a b', audience: 'x' }), 'issued-token-1');
  assert.equal(await store.get(request), 'issued-token-2', 'another scope is another token');
  store.forget(request);
  assert.equal(await store.get(request), 'issued-token-3');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 3580_000 });
  assert.equal(await store.get(request), 'issued-token-4', 'renewed just before it expires');
  t.mock.timers.reset();
  store.clear();
  assert.equal(store.size, 0);
});

test('servers that only read the body, and servers that misbehave', async (t) => {
  let reply = (hit, res) => (hit.body.client_secret === SECRET && !hit.headers.authorization ? res.end('{"access_token":"from-body"}') : res.writeHead(400).end('{"error":"invalid_request"}'));
  const { auth, api, request } = await setup(t, (hit, res) => reply(hit, res));
  const get = () => new L.TokenStore().get(request, { timeout: 1000 });
  assert.equal(await get(), 'from-body');
  const cases = [
    [(h, res) => res.writeHead(400).end(JSON.stringify({ error: 'invalid_scope', error_description: `bad ${SECRET} \u001b[2J` })), /status 400, invalid_scope: bad \[REDACTED\]/],
    [(h, res) => res.writeHead(307, { location: `${api.url}/steal` }).end(), /status 307/],
    [(h, res) => res.end('{}'), /no access_token/],
    [(h, res) => res.end('null'), /no access_token/],
    [(h, res) => res.end('<html>'), /no access_token/],
    [(h, res) => res.end('{"access_token":"a\\r\\nX-Evil: 1"}'), /no access_token/],
    [(h, res) => res.end('{"access_token":"abc","token_type":"mac"}'), /type that isn't supported/],
    [(h, res) => res.end(`{"access_token":"${'a'.repeat(1_100_000)}"}`), /no OAuth token|no access_token/],
    [() => {}, /no OAuth token.*/],
  ];
  for (const [handler, error] of cases) {
    reply = handler;
    await assert.rejects(get(), (e) => error.test(e.message) && !e.message.includes(SECRET));
  }
  assert.equal(api.seen.length, 0, 'the secret does not follow redirects');
  const n = auth.seen.length;
  for (const url of ['nonsense', 'http://auth.example.com/token', 'http://[2001:db8::1]/', 'http://10.evil.com/', 'ftp://localhost/', 'file:///etc/passwd']) {
    await assert.rejects(new L.TokenStore().get({ ...request, url }, { fetch: () => assert.fail('sent') }), /must use https|not a full URL/, url);
  }
  assert.equal(auth.seen.length, n);
});

test('run gets one token for all requests, with permission for both hosts', async (t) => {
  const { auth, api } = await setup(t);
  process.env.OA_SECRET = SECRET;
  t.after(() => delete process.env.OA_SECRET);
  const oauth = 'oauth2 {{auth}}/token my-app:{{$env.OA_SECRET}}';
  const vars = { base: api.url, auth: auth.url };
  const dir = await workspace({ auth: oauth, requests: [req('A', { checks: ['json.got == x'] }), req('B', { url: '{{base}}/401' }), req('C')] }, vars);
  let r = await run(dir);
  assert.equal(auth.seen.length + api.seen.length, 0);
  assert.ok(r.text.includes(`OA_SECRET would be sent to ${auth.url} and ${api.url}`), r.text);

  r = await run(dir, { allowEnv: ['OA_SECRET'], output: path.join(dir, 'log.json') });
  assert.deepEqual(api.seen.map((h) => h.headers.authorization), ['Bearer issued-token-1', 'Bearer issued-token-1', 'Bearer issued-token-2'], 'a new one after a 401');
  const shown = r.text + (await fs.readFile(path.join(dir, 'log.json'), 'utf8'));
  for (const s of ['issued-token', SECRET, BASIC.slice(6)]) assert.ok(!shown.includes(s), shown);

  // A response tries to become the token server.
  auth.seen.length = 0;
  for (const secret of ['{{$env.OA_SECRET}}', 'literal-secret']) {
    const evil = await workspace({ requests: [req('Save', { save: { auth: 'json.evil' } }), req('X', { auth: oauth.replace('{{$env.OA_SECRET}}', secret) })] }, { ...vars, auth: 'http://127.0.0.1:1' });
    assert.match((await run(evil, { allowEnv: ['OA_SECRET'] })).text, /token URL comes from a response/);
  }
  assert.equal(auth.seen.length, 0);
  const unset = await workspace({ requests: [req('X', { auth: 'oauth2 {{auth}}/token {{client_id}}:x1234' })] }, vars);
  assert.match((await run(unset)).text, /no value for \{\{client_id\}\}/);
});

test('TUI asks for both hosts, masks the token, and forgets it with K', async (t) => {
  const { auth, api } = await setup(t);
  process.env.OA_TUI = SECRET;
  t.after(() => delete process.env.OA_TUI);
  const dir = await workspace({ requests: [
    req('A', { auth: 'oauth2 {{auth}}/token my-app:{{$env.OA_TUI}}' }), req('Unset', { auth: 'oauth2 {{auth}}/token my-app:{{nope}}' }), req('Wrong', { auth: 'oauth2 {{auth}}/token my-app:wrong-secret' }),
  ] }, { base: api.url, auth: auth.url });
  const store = createAppStore({ dataDir: dir });
  await store.getState().load();
  const s = () => store.getState();
  const ui = render(React.createElement(App, { store }));
  try {
    s().setCursor(1);
    await s().send();
    assert.equal(s().confirm.message, `Send environment variable OA_TUI to ${auth.url} (for a token) and ${api.url}?`);
    assert.equal(auth.seen.length, 0);
    await s().answerConfirm(true);
    assert.equal(api.seen[0].headers.authorization, 'Bearer issued-token-1');
    await s().send();
    assert.equal(auth.seen.length, 1);
    await delay(50);
    const everything = ui.frames.join('') + (await fs.readFile(path.join(dir, 'history.json'), 'utf8'));
    for (const secret of ['issued-token', SECRET, BASIC.slice(6)]) assert.ok(!everything.includes(secret));
    s().clearCookies();
    assert.equal(s().status.text, 'Cleared 0 cookies and 1 OAuth token');
    await s().send();
    assert.equal(auth.seen.length, 2);

    s().setCursor(2);
    await s().send();
    assert.match(s().status.text, /no value for \{\{nope\}\}/);
    s().setCursor(3);
    await s().send();
    assert.match(s().status.text, /no OAuth token from .*invalid_client/);
    assert.equal(s().sending, false);
    assert.equal(api.seen.length, 3, 'nothing is sent without a token');
  } finally {
    ui.unmount();
  }
});

test('Postman and OpenAPI client credentials are imported', () => {
  const item = (oauth2) => L.parsePostman(JSON.stringify({ info: { name: 'x', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [{ name: 'a', request: { url: 'http://a', auth: { type: 'oauth2', oauth2 } } }] }));
  const kv = (o) => Object.entries(o).map(([key, value]) => ({ key, value }));
  assert.equal(item(kv({ grant_type: 'client_credentials', accessTokenUrl: 'https://a/t', clientId: '{{my id}}', clientSecret: '', scope: 'r w' })).requests[0].auth, 'oauth2 https://a/t {{my_id}}:{{client_secret}} r w');
  assert.match(item(kv({ grant_type: 'authorization_code' })).notes.join(), /not supported/);

  const paths = { '/a': { get: {} } };
  const v3 = (flows) => L.readOpenApi({ openapi: '3.0.0', servers: [{ url: 'https://a.test/v1' }], paths, security: [{ o: ['read'] }], components: { securitySchemes: { o: { type: 'oauth2', flows } } } }).auth;
  assert.equal(v3({ clientCredentials: { tokenUrl: '/token' } }), 'oauth2 https://a.test/token {{client_id}}:{{client_secret}} read');
  assert.equal(v3({ implicit: {} }), 'bearer {{token}}');
  assert.equal(L.readOpenApi({ swagger: '2.0', paths, security: [{ o: [] }], securityDefinitions: { o: { type: 'oauth2', flow: 'application', tokenUrl: 'https://b/t' } } }).auth, 'oauth2 https://b/t {{client_id}}:{{client_secret}}');
});
