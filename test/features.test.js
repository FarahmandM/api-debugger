import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripVTControlCharacters } from 'node:util';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import React from 'react';
import { render } from 'ink-testing-library';
import * as L from '../dist/index.js';
import { applyAuth, describeAuth, parseAuth } from '../dist/core/auth.js';
import { inTreeOrder, normalizeFolder } from '../dist/core/folders.js';
import { parseCurl, toCurl } from '../dist/core/curl.js';
import { runCollectionCommand, runImportCommand } from '../dist/commands.js';
import { createAppStore } from '../dist/store/useAppStore.js';
import { App } from '../dist/tui/App.js';
import { tempDir, delay } from './helpers.js';

async function serve(t, handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    req.resume();
    seen.push({ method: req.method, url: req.url, headers: req.headers });
    res.setHeader('content-type', 'application/json');
    handler ? handler(req, res) : res.end('{}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${server.address().port}`, seen };
}

const req = (name, r = {}) => ({ id: name, name, method: 'GET', url: '{{base}}/', headers: {}, ...r });

async function workspace(collection, vars = {}) {
  const dir = await tempDir();
  await fs.writeFile(path.join(dir, 'environment.json'), JSON.stringify(vars));
  if (collection) await new L.CollectionStore(dir).save({ id: 'api', name: 'API', ...collection });
  return dir;
}

function io() {
  const out = [];
  return { stdout: (s) => out.push(s), stderr: (s) => out.push(s), readStdin: async () => '', get text() { return out.join('\n').replace(/\x1b\[[0-9;]*m/g, ''); } };
}

test('auth: parsed, applied, and shown without its secrets', () => {
  const vars = { u: 'ada', p: 'pa:ss' };
  const fill = (s) => s.replace(/\{\{(\w+)\}\}/g, (_, n) => vars[n]);
  assert.deepEqual(applyAuth('Basic {{u}}:{{p}}', fill).header, ['Authorization', `Basic ${Buffer.from('ada:pa:ss').toString('base64')}`]);
  assert.deepEqual(applyAuth(' bearer  abc ', fill).header, ['Authorization', 'Bearer abc']);
  assert.deepEqual(applyAuth('apikey X-Key: k v', fill).header, ['X-Key', 'k v']);
  assert.deepEqual(applyAuth('apikey ?key=k=v', fill).query, ['key', 'k=v']);
  assert.deepEqual(applyAuth('none', fill), { secrets: [] });
  for (const bad of ['', 'bearer', 'digest a:b', 'apikey', 'apikey X-Key', 'apikey ?=v', 'none x']) {
    assert.throws(() => parseAuth(bad), /Invalid auth/, bad);
    assert.equal(describeAuth(bad), L.REDACTED);
  }
  assert.equal(describeAuth('basic ada:hunter2'), 'basic ada:[REDACTED]');
  assert.equal(describeAuth('bearer x{{t}}'), 'bearer [REDACTED]');
  assert.equal(describeAuth('apikey ?k={{$env.K}}'), 'apikey ?k={{$env.K}}');

  const resolved = L.resolveRequest(req('a', { url: 'http://a/x?y=1#z', auth: 'apikey ?k=a b&c' }), {});
  assert.equal(resolved.url, 'http://a/x?y=1&k=a%20b%26c#z');
  assert.deepEqual(L.resolveRequest(req('a', { headers: { authorization: 'mine' }, auth: 'bearer x' }), {}).headers, { authorization: 'mine' });
});

test('auth goes to curl and back', () => {
  const base = { method: 'GET', url: 'http://a.test/', headers: {} };
  const round = (auth) => parseCurl(toCurl({ ...base, auth }, { redact: false })).request;
  assert.equal(round("basic ada:it's {{$env.PW}}").auth, "basic ada:it's {{$env.PW}}");
  assert.equal(round('bearer abc').headers.Authorization, 'Bearer abc');
  assert.equal(round('apikey X-K: v').headers['X-K'], 'v');
  assert.equal(round('apikey ?k=a&b').url, 'http://a.test/?k=a%26b');
  for (const auth of ['basic ada:hunter2', 'bearer hunter2', 'apikey X-Odd: hunter2', 'apikey ?odd=hunter2']) {
    const out = toCurl({ ...base, auth });
    assert.ok(!out.includes('hunter2') && out.includes('REDACTED'), out);
  }
  assert.ok(toCurl({ ...base, auth: 'apikey ?odd={{$env.PW}}' }).includes('odd=\'"$PW"') );
  assert.equal(parseCurl('curl --oauth2-bearer tok http://a').request.auth, 'bearer tok');
});

test('folders: normalized, grouped, and in tree order', () => {
  assert.equal(normalizeFolder(' /Users // Admin/ '), 'Users/Admin');
  assert.equal(normalizeFolder(Array(50).fill('a').join('/')).split('/').length, 10);
  const list = [req('1', { folder: 'A' }), req('2'), req('3', { folder: 'A/B' }), req('4', { folder: 'A' }), req('5', { folder: '__proto__/x' })];
  assert.deepEqual(inTreeOrder(list).map((r) => r.name), ['1', '3', '4', '2', '5']);
});

test('cookie jar follows the browser rules', () => {
  const sent = (jar, url) => jar.for(url).map((c) => `${c.name}=${c.value}`).join('; ');
  const jar = new L.CookieJar();
  const at = (url, ...lines) => jar.store(url, lines);
  at('https://api.a.test/v1/login', 'sid=1', 'deep=2; Path=/v1/x', 'all=3; Domain=.a.test; Path=/', 'eq=a=b; Path=/', 'sec=4; Secure; Path=/', 'old=5; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  assert.equal(sent(jar, 'https://api.a.test/v1/x/y'), 'deep=2; sid=1; all=3; eq=a=b; sec=4');
  assert.equal(sent(jar, 'https://api.a.test/v10'), 'all=3; eq=a=b; sec=4');
  assert.equal(sent(jar, 'http://api.a.test/'), 'all=3; eq=a=b', 'Secure needs https');
  assert.equal(sent(jar, 'https://other.a.test/'), 'all=3');
  assert.equal(sent(jar, 'https://nota.test/'), '');
  at('https://api.a.test/v1/z', 'sid=; Max-Age=0; Expires=Fri, 01 Jan 2100 00:00:00 GMT');
  assert.ok(!sent(jar, 'https://api.a.test/v1/').includes('sid'));

  // Cookies nobody should be able to set.
  jar.clear();
  at('https://evil.test/', 'a=1; Domain=victim.test', 'b=1; Domain=test', '__Host-c=1; Secure; Domain=evil.test; Path=/', '__Secure-d=1', '=x', 'novalue', `big=${'x'.repeat(5000)}`);
  at('https://evil.co.uk/', 'e=1; Domain=co.uk');
  at('http://evil.test/', 'f=1; Secure');
  at('http://10.0.0.1/', 'g=1; Domain=0.0.1');
  assert.equal(jar.size, 0);
  at('https://www.ibm.de/', 'ok=1; Domain=ibm.de');
  assert.equal(sent(jar, 'https://ibm.de/'), 'ok=1');
  at('http://localhost:3000/', 'dev=1; Secure');
  assert.equal(sent(jar, 'http://localhost:3000/'), 'dev=1');
  for (let i = 0; i < 1500; i++) at('https://many.test/', `c${i}=1`);
  assert.equal(jar.size, 1000);
});

test('requests keep cookies, also from redirects, and never leak them to another host', async (t) => {
  const other = await serve(t);
  const { url, seen } = await serve(t, (r, res) => {
    if (r.url === '/login') return res.writeHead(302, { location: '/home', 'set-cookie': 'sid=s3cr3t-value; HttpOnly; Path=/' }).end();
    if (r.url === '/away') return res.writeHead(302, { location: other.url.replace('127.0.0.1', 'localhost') }).end();
    res.end('{}');
  });
  const cookies = new L.CookieJar();
  await L.executeRequest(`${url}/login`, { cookies });
  assert.equal(seen[1].headers.cookie, 'sid=s3cr3t-value');
  const { data } = await L.executeRequest(`${url}/x`, { cookies, headers: { Cookie: 'mine=1; sid=own' } });
  assert.equal(seen[2].headers.cookie, 'mine=1; sid=own', 'a cookie in the request wins');
  assert.equal(data.request.jarCookies, undefined);
  const away = await L.executeRequest(`${url}/away`, { cookies, headers: { 'X-Odd': 'k' }, sensitiveHeaders: ['x-odd'] });
  assert.deepEqual(away.data.request.jarCookies, ['sid']);
  assert.ok(!JSON.stringify(away.data).includes('s3cr3t-value'));
  assert.equal(other.seen[0].headers.cookie, undefined);
  assert.equal(other.seen[0].headers['x-odd'], undefined);
  await L.executeRequest(`${url}/x`);
  assert.equal(seen.at(-1).headers.cookie, undefined, 'only with a jar');
});

test('run: collection auth, folders, cookies, and masked secrets', async (t) => {
  const { url, seen } = await serve(t, (r, res) => {
    if (r.url === '/login') res.setHeader('set-cookie', 'session=cookie-secret; HttpOnly');
    res.end(JSON.stringify({ auth: r.headers.authorization ?? '', key: r.headers['x-odd'] ?? '', cookie: r.headers.cookie ?? '' }));
  });
  process.env.FT_SECRET = 'ft-secret-value';
  t.after(() => delete process.env.FT_SECRET);
  const show = ['json.auth == x', 'json.key == x', 'json.cookie == x'];
  const dir = await workspace({
    auth: 'basic ada:{{pw}}',
    requests: [
      req('Login', { url: '{{base}}/login', auth: 'none' }),
      req('Me', { folder: 'Users/Own', checks: show }),
      req('Key', { folder: 'Users', auth: 'apikey X-Odd: odd-secret', checks: show }),
    ],
  }, { base: url, pw: 'pw-secret' });
  const run = async (target, opts = {}) => {
    const o = io();
    seen.length = 0;
    return { code: await runCollectionCommand(target, { dir, ...opts }, o), text: o.text };
  };
  const all = await run('api', { output: path.join(dir, 'log.json') });
  assert.equal(seen[0].headers.authorization, undefined);
  const basic = `Basic ${Buffer.from('ada:pw-secret').toString('base64')}`;
  assert.deepEqual([seen[1].headers.authorization, seen[1].headers.cookie], [basic, 'session=cookie-secret']);
  assert.deepEqual([seen[2].headers['x-odd'], seen[2].headers.authorization], ['odd-secret', undefined]);
  const leaks = all.text + (await fs.readFile(path.join(dir, 'log.json'), 'utf8'));
  for (const s of ['pw-secret', basic.slice(6), 'odd-secret', 'cookie-secret']) assert.ok(!leaks.includes(s), `${s}\n${leaks}`);
  assert.match(all.text, /Users \/ Own \/ Me/);

  await run('api', { cookies: false });
  assert.equal(seen[1].headers.cookie, undefined);
  await run('api/users');
  assert.equal(seen.length, 2);
  await run('API/Users/Own');
  assert.equal(seen.length, 1);
  await run('api/Users/Key');
  assert.equal(seen[0].headers['x-odd'], 'odd-secret');

  // Collection auth needs the same permission, and masked values are never sent.
  await new L.CollectionStore(dir).save({ id: 'api', name: 'API', auth: 'bearer {{$env.FT_SECRET}}', requests: [req('A')] });
  const blocked = await run('api');
  assert.equal(seen.length, 0);
  assert.match(blocked.text, /--allow-env FT_SECRET/);
  await new L.CollectionStore(dir).save({ id: 'api', name: 'API', requests: [req('A', { auth: 'basic ada:[REDACTED]' }), req('B', { auth: 'bearer {{nope}}' }), req('C', { auth: 'wrong' })] });
  const bad = await run('api');
  assert.equal(seen.length, 0);
  assert.match(bad.text, /still contains \[REDACTED\][\s\S]*no value for \{\{nope\}\}[\s\S]*Invalid auth/);
});

const OPENAPI = `
openapi: 3.0.3
info: { title: Pet Shop }
servers: [{ url: 'https://{region}.shop.test/v1/', variables: { region: { default: eu } } }]
security: [{ jwt: [] }]
paths:
  /pets/{id}:
    parameters: [{ $ref: '#/components/parameters/Id' }]
    get:
      summary: Get a pet
      tags: [Pets/All]
      parameters:
        - { name: fields, in: query, required: true, schema: { type: string } }
        - { name: optional, in: query, schema: { type: string } }
        - { name: X-Trace, in: header, required: true, example: t1 }
      responses: { '200': {}, '404': {} }
    put:
      operationId: putPet
      security: []
      requestBody: { content: { application/json: { schema: { $ref: '#/components/schemas/Pet' } } } }
      responses: { '200': {}, '204': {} }
  /upload:
    post:
      security: [{ key: [] }]
      requestBody:
        content:
          multipart/form-data:
            schema: { type: object, properties: { title: { type: string, example: '@etc' }, file: { type: string, format: binary } } }
      responses: { default: {} }
components:
  parameters: { Id: { name: id, in: path, required: true, schema: { type: integer } } }
  securitySchemes:
    jwt: { type: http, scheme: bearer }
    key: { type: apiKey, in: header, name: X Key }
  schemas:
    Pet:
      allOf:
        - { type: object, properties: { id: { type: integer, readOnly: true }, name: { type: string, example: Rex } } }
        - { type: object, properties: { tags: { type: array, items: { type: string } }, parent: { $ref: '#/components/schemas/Pet' } } }
`;

test('OpenAPI descriptions become a collection', async () => {
  const dir = await workspace(undefined, { base: 'http://taken' });
  const file = path.join(dir, 'api.yaml');
  await fs.writeFile(file, OPENAPI);
  const o = io();
  assert.equal(await runImportCommand(file, { dir }, o), 0, o.text);
  assert.match(o.text, /no value yet[^\n]*: token, id, fields, api_key/);
  assert.deepEqual(await L.loadEnvironment(dir), { base: 'http://taken', pet_shop_base: 'https://eu.shop.test/v1' });
  const [c] = await new L.CollectionStore(dir).list();
  assert.deepEqual([c.name, c.auth], ['Pet Shop', 'bearer {{token}}']);
  const [get, put, up] = c.requests.map(({ id, ...r }) => r);
  assert.deepEqual(get, {
    name: 'Get a pet', folder: 'Pets-All', method: 'GET', url: '{{pet_shop_base}}/pets/{{id}}?fields={{fields}}', headers: { 'X-Trace': 't1' }, checks: ['status == 200'],
  });
  assert.deepEqual([put.name, put.auth, put.checks], ['putPet', 'none', ['status < 300']]);
  const body = JSON.parse(put.body);
  assert.deepEqual([body.name, body.tags, 'id' in body, body.parent.name], ['Rex', ['string'], false, 'Rex']);
  assert.deepEqual([up.auth, up.form, up.checks], ['apikey X-Key: {{api_key}}', ['title=etc', 'file=@file.bin'], undefined]);

  await fs.writeFile(file, 'a: [');
  assert.equal(await runImportCommand(file, { dir }, io()), 1);
  await fs.writeFile(file, 'just: yaml');
  assert.equal(await runImportCommand(file, { dir }, io()), 1);
});

test('Swagger 2 descriptions are read too', () => {
  const r = L.readOpenApi({
    swagger: '2.0', host: 'a.test', basePath: '/v2', schemes: ['http', 'https'], securityDefinitions: { b: { type: 'basic' }, q: { type: 'apiKey', in: 'query', name: 'key' } }, security: [{ b: [] }],
    definitions: { P: { type: 'object', properties: { n: { type: 'number', minimum: 3 } } } },
    paths: { '/p': {
      post: { security: [{ q: [] }], parameters: [{ in: 'body', name: 'b', schema: { $ref: '#/definitions/P' } }], responses: { 201: {} } },
      put: { parameters: [{ in: 'formData', name: 'a', type: 'string', default: 'x y' }, { in: 'formData', name: 'b', type: 'string' }] },
    } },
  });
  assert.equal(r.variables.base, 'https://a.test/v2');
  assert.equal(r.auth, 'basic {{username}}:{{password}}');
  assert.deepEqual([r.requests[0].body, r.requests[0].auth, r.requests[0].name], ['{\n  "n": 3\n}', 'apikey ?key={{api_key}}', 'POST /p']);
  assert.equal(r.requests[1].body, 'a=x%20y&b={{b}}');
});

test('hostile API descriptions finish quickly', async () => {
  const start = performance.now();
  const props = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`p${i}`, { $ref: '#/components/schemas/A' }]));
  const A = { type: 'object', properties: props, allOf: Array(30).fill({ $ref: '#/components/schemas/A' }) };
  const paths = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`/${i}${'{'.repeat(2000)}`, { post: { requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/A' } } } } } }]));
  const root = { openapi: '3.0.0', servers: [{ url: '{'.repeat(50000) }], paths, components: { schemas: { A, L: { $ref: '#/components/schemas/L' } } } };
  assert.equal(L.readOpenApi(root).requests.length, 50);
  assert.throws(() => L.readOpenApi({ openapi: '3.0.0', paths: { '/a': { $ref: '#/paths/~1a' } } }), /no operations/);
  L.readOpenApi({ openapi: '3.0.0', paths: { '/a': { get: { parameters: [{ $ref: '#/__proto__/x' }, null, 3], security: [{ constructor: [] }] } } } });

  const dir = await workspace();
  const file = path.join(dir, 'bomb.yaml');
  let bomb = 'a0: &a0 [x,x,x,x,x,x,x,x,x]\n';
  for (let i = 1; i < 12; i++) bomb += `a${i}: &a${i} [${Array(9).fill(`*a${i - 1}`).join(',')}]\n`;
  await fs.writeFile(file, bomb);
  assert.equal(await runImportCommand(file, { dir }, io()), 1);
  new L.CookieJar().store('http://a.test/', [`a=${' '.repeat(4000)}`, ';'.repeat(4000)]);
  parseAuth(`apikey ${'a'.repeat(100000)}`.replace(/$/, ': v'));
  assert.ok(performance.now() - start < 5000, `${performance.now() - start}ms`);
});

test('TUI: folders, collection auth, and cookies', async (t) => {
  const { url, seen } = await serve(t, (r, res) => {
    if (r.url === '/login') res.setHeader('set-cookie', 'sid=cookie-secret; HttpOnly');
    res.end(JSON.stringify({ got: r.headers.cookie ?? 'none', auth: r.headers.authorization ?? '' }));
  });
  const dir = await workspace({
    auth: 'bearer tok-literal',
    requests: [req('Login', { url: '{{base}}/login', folder: 'Users' }), req('Own', { folder: 'Users/Admin', url: '{{base}}/own' }), req('Masked', { auth: 'basic ada:[REDACTED]' })],
  }, { base: url });
  const store = createAppStore({ dataDir: dir });
  await store.getState().load();
  const s = () => store.getState();
  const go = (name) => s().setCursor(s().tree().findIndex((i) => i.type === 'request' && i.request.name === name));
  const ui = render(React.createElement(App, { store }));
  const wait = async (check) => {
    for (let i = 0; i < 300 && !check(); i++) await delay(10);
    assert.ok(check(), `${check}\n${ui.lastFrame()}`);
  };
  try {
    await wait(() => /▾ Users \(2\)/.test(ui.lastFrame()) && /▾ Admin \(1\)/.test(ui.lastFrame()));
    go('Login');
    await wait(() => /bearer \[REDACTED\]\s+\(from the collection\)/.test(ui.lastFrame()));
    await s().send();
    assert.equal(seen[0].headers.authorization, 'Bearer tok-literal');
    go('Own');
    await s().send();
    assert.equal(seen[1].headers.cookie, 'sid=cookie-secret');
    s().setView('headers');
    await wait(() => /Cookies sent from the jar/.test(ui.lastFrame()));
    s().setView('response');
    await delay(50);
    const everything = ui.frames.join('') + (await fs.readFile(path.join(dir, 'history.json'), 'utf8'));
    assert.ok(!everything.includes('cookie-secret') && !everything.includes('tok-literal'));

    ui.stdin.write('K');
    await wait(() => /Cleared 1 cookie/.test(ui.lastFrame()));
    await s().send();
    assert.equal(seen[2].headers.cookie, undefined);

    go('Masked');
    await s().send();
    assert.equal(seen.length, 3, 'a masked password is not sent');
    assert.match(s().status.text, /\[REDACTED\]/);

    // Things that can go to any host don't get the collection's credentials.
    s().importCurl('curl http://elsewhere.test');
    assert.equal(s().editor.initial.auth, 'none');
    s().cancelEditor();
    s().setCursor(s().tree().findIndex((i) => i.type === 'history'));
    s().openEditor();
    assert.equal(s().editor.initial.auth, 'none');
    s().cancelEditor();

    // Folders: new requests land inside, they collapse, filter and delete.
    s().setCursor(s().tree().findIndex((i) => i.type === 'folder' && i.name === 'Admin'));
    s().newRequest();
    assert.equal(s().editor.initial.folder, 'Users/Admin');
    assert.equal(await s().saveEditor({ ...s().editor.initial, url: 'http://a', auth: 'nope' }), false);
    assert.ok(await s().saveEditor({ ...s().editor.initial, name: 'New', url: 'http://a' }));
    s().setCursor(1);
    assert.equal(s().selected().type, 'folder');
    await s().activate();
    s().setSearch('admin own');
    await wait(() => /Own/.test(ui.lastFrame()));
    s().setSearch('');
    s().setCursor(1);
    s().askDelete();
    assert.match(s().confirm.message, /Delete folder "Users" and its 3 request/);
    await s().answerConfirm(true);
    assert.deepEqual((await new L.CollectionStore(dir).list())[0].requests.map((r) => r.name), ['Masked']);
    assert.equal((await new L.CollectionStore(dir).list())[0].auth, 'bearer tok-literal', 'saving keeps the collection auth');
  } finally {
    ui.unmount();
  }
});

test('the editor and the help fit small terminals', async () => {
  const dir = await workspace({ requests: [req('Listing')] });
  const store = createAppStore({ dataDir: dir });
  await store.getState().load();
  store.getState().setCursor(1);
  const ui = render(React.createElement(App, { store }));
  const at = async (rows) => {
    ui.stdout.rows = rows;
    ui.stdout.emit('resize');
    await delay(40);
  };
  const fits = (rows, text) => {
    // In a real terminal, Node turns colours on for the tests.
    const frame = stripVTControlCharacters(ui.lastFrame());
    const lines = frame.split('\n');
    assert.ok(lines.length <= rows, `${lines.length} lines in ${rows}\n${frame}`);
    assert.match(lines[1], /^╔═+╗$/);
    assert.ok(lines.some((l) => /^╚═+╝$/.test(l)), frame);
    assert.match(frame, text);
  };
  try {
    for (const rows of [40, 24, 20, 15]) {
      await at(rows);
      store.getState().openEditor();
      for (const label of ['Collection', 'Folder', 'Name', 'Method', 'URL', 'Auth', 'Headers', 'Body', 'Form', 'Checks', 'Save']) {
        await delay(20);
        fits(rows, new RegExp(`║ › ${label} `));
        ui.stdin.write('\t');
      }
      if (rows === 20) assert.match(stripVTControlCharacters(ui.lastFrame()), /Name +Listing/);
      store.getState().cancelEditor();
      await delay(20);
      ui.stdin.write('?');
      await delay(40);
      fits(rows, /Keys/);
      for (let i = 0; i < 30 && /scroll \(\d/.test(ui.lastFrame()); i++) ui.stdin.write('j');
      await delay(40);
      fits(rows, /environment variables\./);
      ui.stdin.write('x');
      await delay(40);
      assert.equal(store.getState().mode, 'browse');
    }
  } finally {
    ui.unmount();
  }
});
