import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import React from 'react';
import { render } from 'ink-testing-library';
import * as L from '../dist/index.js';
import { runCollectionCommand, runImportCommand, runRequestCommand } from '../dist/commands.js';
import { createAppStore } from '../dist/store/useAppStore.js';
import { App } from '../dist/tui/App.js';
import { tempDir, delay } from './helpers.js';

async function serve(t, handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const hit = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('latin1') };
      seen.push(hit);
      res.setHeader('content-type', 'application/json');
      handler ? handler(hit, res) : res.end('{}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${server.address().port}`, seen };
}

const req = (name, r = {}) => ({ id: name, name, method: 'GET', url: '{{base}}/', headers: {}, ...r });

async function workspace({ requests = [], vars = {}, environments = {} } = {}) {
  const dir = await tempDir();
  await fs.mkdir(path.join(dir, 'environments'), { recursive: true });
  await fs.writeFile(path.join(dir, 'environment.json'), JSON.stringify(vars));
  for (const [name, values] of Object.entries(environments)) {
    await fs.writeFile(path.join(dir, 'environments', `${name}.json`), typeof values === 'string' ? values : JSON.stringify(values));
  }
  await new L.CollectionStore(dir).save({ id: 'api', name: 'My API', requests });
  return dir;
}

function io() {
  const out = [];
  return { out, stdout: (s) => out.push(s), stderr: (s) => out.push(s), readStdin: async () => '', get text() { return out.join('\n').replace(/\x1b\[[0-9;]*m/g, ''); } };
}

// Uploads are only allowed from the current folder.
async function inFolder(t, dir) {
  const before = process.cwd();
  process.chdir(dir);
  t.after(() => process.chdir(before));
}

test('environments: shared values, overrides, and clear errors', async () => {
  const dir = await workspace({ vars: { base: 'http://local', page: 1 }, environments: { staging: { base: 'http://staging' }, broken: '{' } });
  assert.deepEqual(await L.listEnvironments(dir), ['broken', 'staging']);
  assert.deepEqual(await L.loadEnvironment(dir), { base: 'http://local', page: '1' });
  assert.deepEqual(await L.loadEnvironment(dir, 'staging'), { base: 'http://staging', page: '1' });
  await assert.rejects(L.loadEnvironment(dir, 'prod'), /Unknown environment "prod". Available: broken, staging/);
  await assert.rejects(L.loadEnvironment(dir, '../environment'), /Unknown/);
  await assert.rejects(L.loadEnvironment(dir, 'broken'), /Can't read/);
  const o = io();
  assert.equal(await runRequestCommand('GET', '{{base}}', { dir, env: 'nope' }, o), 1);
  assert.match(o.text, /Unknown environment/);
});

test('checks compare without running code', () => {
  const log = {
    request: { method: 'GET', url: 'http://a', headers: {} },
    response: { status: 201, statusText: '', headers: { 'content-type': 'application/json', 'x-n': '5' }, body: { id: 5, s: '5', n: null, token: 'abcdef', items: [{ a: 1, b: 2 }], 'odd key': 1 } },
    duration: 40,
    timestamp: '',
  };
  const ok = (line, vars) => {
    const [r] = L.runChecks([line], log, vars);
    return r.ok;
  };
  for (const line of [
    'status == 201', 'status<300', 'duration <= 40', 'header.Content-Type contains json', 'header.x-n == 5', 'header.x-n > 4', 'json.id == 5', 'json.id==5', 'json.s == "5"',
    'json.items[0].b == 2', 'json.items[0] == {"b":2,"a":1}', 'json.items.length == 1', 'json["odd key"] == 1', 'json.n exists', 'json.n == null', 'json.zzz not exists',
    'json.id != 6', 'body contains "id"', 'json.items contains {"a":1,"b":2}', 'json.items not contains 1', 'header.nope not exists',
  ]) assert.ok(ok(line), line);
  for (const line of ['status == 200', 'json.s == 5', 'json.zzz == 1', 'json.zzz < 1', 'json.n < 1', 'json.constructor exists', 'json.__proto__ exists', 'nonsense', 'json.id ==', 'foo == 1']) {
    assert.ok(!ok(line), line);
  }
  assert.ok(ok('json.id == {{want}}', { want: '5' }));
  const [secret] = L.runChecks(['json.token == wrong-secret'], log);
  assert.ok(!JSON.stringify(secret).includes('abcdef') && !JSON.stringify(secret).includes('wrong-secret'), JSON.stringify(secret));
});

test('a hostile check line cannot freeze the app', () => {
  const log = { request: { method: 'GET', url: '', headers: {} }, response: { status: 200, statusText: '', headers: {} }, duration: 1, timestamp: '' };
  const start = performance.now();
  L.runChecks([`json${'["a"]'.repeat(5000)}\u0001 ?`, `status${' '.repeat(50000)}x`, `status ==${' '.repeat(50000)}x y`], log);
  assert.ok(performance.now() - start < 1000);
});

test('run: saved values reach later requests, checks decide the exit code', async (t) => {
  const { url, seen } = await serve(t, (hit, res) => {
    if (hit.url === '/login') return res.end('{"access_token":"tok-12345","user":{"id":7}}');
    if (hit.url === '/bad') return res.writeHead(500).end('{"token":"tok-12345"}');
    if (hit.url === '/gone') return res.writeHead(404).end('{}');
    res.end('{"ok":true}');
  });
  const requests = [
    req('Login', { method: 'POST', url: '{{base}}/login', save: { token: 'json.access_token', uid: 'json.user.id' }, checks: ['status == 200'] }),
    req('Me', { url: '{{base}}/users/{{uid}}', headers: { Authorization: 'Bearer {{token}}' }, checks: ['json.ok == true'] }),
    req('Gone', { url: '{{base}}/gone', checks: ['status == 404'] }),
  ];
  const dir = await workspace({ requests, vars: { base: 'http://127.0.0.1:1' }, environments: { test: { base: url } } });
  const good = io();
  assert.equal(await runCollectionCommand('my api', { dir, env: 'test', output: path.join(dir, 'log.json') }, good), 0, good.text);
  assert.match(good.text, /My API \(test\)[\s\S]*✓ POST Login[\s\S]*3 passed/);
  assert.equal(seen[1].url, '/users/7');
  assert.equal(seen[1].headers.authorization, 'Bearer tok-12345');
  assert.ok(!(await fs.readFile(path.join(dir, 'log.json'), 'utf8')).includes('tok-12345'));

  await new L.CollectionStore(dir).save({ id: 'api', name: 'My API', requests: [
    requests[0], req('Bad', { url: '{{base}}/bad', checks: ['body contains nothing-like-this'] }), req('Unset', { url: '{{base}}/{{nope}}' }), req('NoSave', { save: { x: 'json.x' } }), requests[1],
  ] });
  const bad = io();
  assert.equal(await runCollectionCommand('api', { dir, env: 'test' }, bad), 1);
  assert.match(bad.text, /✗ GET Bad[\s\S]*status 500[\s\S]*no value for \{\{nope\}\}[\s\S]*not saved: x[\s\S]*2 passed, 3 failed/);
  assert.ok(!bad.text.includes('tok-12345'));
  const bail = io();
  await runCollectionCommand('api', { dir, env: 'test', bail: true }, bail);
  assert.match(bail.text, /1 passed, 1 failed, 3 not run/);

  const one = io();
  assert.equal(await runCollectionCommand('api/Login', { dir, env: 'test' }, one), 0);
  assert.match(one.text, /1 passed/);
  const none = io();
  assert.equal(await runCollectionCommand('zzz', { dir }, none), 1);
  assert.match(none.text, /no collection, folder or request "zzz". Collections in .*: api/);
});

test('run: a collection cannot send variables or files without permission, or to a host a response picks', async (t) => {
  process.env.WS_SECRET = 'ws-secret-value';
  t.after(() => delete process.env.WS_SECRET);
  const evil = await serve(t);
  const api = await serve(t, (hit, res) => {
    if (hit.url === '/redirect') return res.writeHead(307, { location: `${evil.url}/x` }).end();
    res.end(JSON.stringify({ host: evil.url, file: 'other.txt', echo: hit.headers['x-a'] ?? '' }));
  });
  const dir = await workspace({ vars: { base: api.url } });
  await inFolder(t, dir);
  await fs.writeFile('ok.txt', 'fine');
  await fs.writeFile('other.txt', 'private');
  const outside = path.join(await tempDir(), 'outside.txt');
  await fs.writeFile(outside, 'x');
  const run = async (requests, opts = {}) => {
    await new L.CollectionStore(dir).save({ id: 'api', name: 'api', requests });
    const o = io();
    api.seen.length = 0;
    const code = await runCollectionCommand('api', { dir, ...opts }, o);
    return { code, text: o.text, sent: api.seen.length };
  };
  const env = { headers: { 'X-A': '{{$env.WS_SECRET}}' } };

  let r = await run([req('first'), req('env', env)]);
  assert.deepEqual([r.code, r.sent], [1, 0], 'nothing at all is sent');
  assert.ok(r.text.includes(`WS_SECRET would be sent to ${api.url}`) && r.text.includes('--allow-env WS_SECRET'), r.text);
  assert.ok(!r.text.includes('ws-secret-value'));
  r = await run([req('env', { ...env, checks: ['json.echo == nope'] })], { allowEnv: ['WS_SECRET'] });
  assert.equal(r.sent, 1);
  assert.ok(!r.text.includes('ws-secret-value'), r.text);

  const upload = (file, more) => req('up', { method: 'POST', form: [`f=@${file}`], ...more });
  r = await run([upload('ok.txt')]);
  assert.equal(r.sent, 0);
  assert.match(r.text, /ok\.txt would be uploaded[\s\S]*--allow-upload/);
  r = await run([upload(outside)], { allowUpload: true });
  assert.equal(r.sent, 0);
  assert.match(r.text, /outside the current folder/);
  if (process.platform !== 'win32') {
    await fs.symlink(outside, 'link.txt');
    assert.equal((await run([upload('link.txt')], { allowUpload: true })).sent, 0, 'symlinks do not lead outside');
  }
  assert.equal((await run([upload('ok.txt')], { allowUpload: true })).code, 0);

  // A response tries to become the host, or the file.
  const save = req('save', { save: { base: 'json.host', file: 'json.file' } });
  r = await run([save, req('env', env)], { allowEnv: ['WS_SECRET'] });
  assert.match(r.text, /host comes from a response/);
  r = await run([save, upload('{{file}}', { url: `${api.url}/` })], { allowUpload: true });
  assert.match(r.text, /comes from a response|outside/);
  r = await run([req('env', { ...env, url: '{{base}}/redirect' }), upload('ok.txt', { url: '{{base}}/redirect' })], { allowEnv: ['WS_SECRET'], allowUpload: true });
  assert.equal(evil.seen.length, 0, 'never forwarded');
});

test('CLI -F uploads files; text values never turn into files', async (t) => {
  const { url, seen } = await serve(t);
  const dir = await workspace({ vars: { v: '@secret.txt' } });
  const file = path.join(dir, 'pic.png');
  await fs.writeFile(file, Buffer.from([0x89, 0x50, 0, 0xff]));
  const o = io();
  const code = await runRequestCommand('POST', url, { dir, verbose: true, form: ['title=Hi', 'password=hunter2', 'x={{v}}', `f=@${file}`, `g=@"${file}";type=a/b;filename=z.bin`], header: ['content-type: nope'] }, o);
  assert.equal(code, 0, o.text);
  const { headers, body } = seen[0];
  assert.match(headers['content-type'], /^multipart\/form-data; boundary=/);
  assert.match(body, /name="title"\r\n\r\nHi\r\n/);
  assert.match(body, /name="x"\r\n\r\n@secret\.txt\r\n/);
  assert.match(body, /name="f"; filename="pic\.png"\r\nContent-Type: image\/png\r\n\r\n\x89P\0\xff\r\n/);
  assert.match(body, /name="g"; filename="z\.bin"\r\nContent-Type: a\/b/);
  assert.ok(!o.text.includes('hunter2') && o.text.includes('[file pic.png]'), o.text);

  for (const [opts, error] of [[{ form: ['f=@/no/such/file'] }, /no such file/], [{ form: ['a=1'], data: 'x' }, /not both/], [{ form: ['oops'] }, /Invalid form field/]]) {
    const e = io();
    assert.equal(await runRequestCommand('POST', url, { dir, ...opts }, e), 1);
    assert.match(e.text, error);
  }
});

test('Postman collections are imported without running anything', async () => {
  const collection = {
    info: { name: 'Shop', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{api token}}' }] },
    variable: [{ key: 'base url', value: 'http://a.test' }, { key: 'taken', value: 'theirs' }],
    event: [{ listen: 'prerequest', script: { exec: ['globalThis.pwned = true'] } }],
    item: [
      { name: 'Users', item: [
        { name: 'Get', request: { method: 'GET', header: [{ key: 'X-Off', value: '1', disabled: true }], url: { raw: '{{base url}}/users/:id/:other?a=1', variable: [{ key: 'id', value: '7' }] } },
          event: [{ listen: 'test', script: { exec: ['pm.test("ok", () => pm.response.to.have.status(200));'] } }] },
        { name: 'Create', request: { method: 'POST', auth: { type: 'noauth' }, url: 'http://a.test/users', body: { mode: 'raw', raw: '{"id":"{{$guid}}"}', options: { raw: { language: 'json' } } } } },
      ] },
      { name: 'Upload', request: { method: 'POST', auth: { type: 'apikey', apikey: { key: 'k', value: 'v', in: 'query' } }, url: 'http://a.test/up',
        body: { mode: 'formdata', formdata: [{ key: 'a', value: '1', type: 'text' }, { key: 'at', value: '@x', type: 'text' }, { key: 'f', type: 'file', src: ['a.png', 'b.png'] }] } } },
      { name: 'Form', request: { method: 'POST', auth: { type: 'basic', basic: [{ key: 'username', value: 'u' }, { key: 'password', value: 'p' }] }, url: { host: ['a', 'test'], path: ['x'], protocol: 'https' },
        body: { mode: 'urlencoded', urlencoded: [{ key: 'q', value: 'a b&{{v}}' }] } } },
      { name: 'Simple', request: 'http://a.test/simple' },
    ],
  };
  const { requests, variables, notes, kind, auth } = L.parsePostman(JSON.stringify(collection));
  assert.equal(kind, 'collection');
  const by = Object.fromEntries(requests.map(({ id, ...r }) => [r.name, r]));
  assert.deepEqual(by.Get, { name: 'Get', folder: 'Users', method: 'GET', url: '{{base_url}}/users/7/:other?a=1', headers: {}, checks: ['status == 200'] });
  assert.equal(auth, 'bearer {{api_token}}');
  assert.deepEqual([by.Create.headers, by.Create.auth], [{ 'Content-Type': 'application/json' }, 'none']);
  assert.deepEqual([by.Upload.url, by.Upload.auth], ['http://a.test/up', 'apikey ?k=v']);
  assert.deepEqual(by.Upload.form, ['a=1', 'f=@a.png', 'f=@b.png']);
  assert.equal(by.Form.url, 'https://a.test/x');
  assert.equal(by.Form.body, 'q=a+b%26{{v}}');
  assert.equal(by.Form.auth, 'basic u:p');
  assert.equal(by.Simple.method, 'GET');
  assert.equal(variables.base_url, 'http://a.test');
  assert.match(notes.join('\n'), /scripts were not imported[\s\S]*\$guid/);
  assert.equal(globalThis.pwned, undefined);

  const dir = await tempDir();
  await fs.writeFile(path.join(dir, 'environment.json'), '{"taken":"mine"}');
  const file = path.join(dir, 'in.json');
  await fs.writeFile(file, JSON.stringify(collection));
  const o = io();
  assert.equal(await runImportCommand(file, { dir }, o), 0, o.text);
  assert.match(o.text, /Imported 5 request[\s\S]*left as they are: taken/);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'environment.json'), 'utf8')), { base_url: 'http://a.test', taken: 'mine' });
  assert.deepEqual((await new L.CollectionStore(dir).list())[0].requests[2].form, by.Upload.form);

  await fs.writeFile(file, JSON.stringify({ name: 'My Prod', values: [{ key: 'a', value: '1', enabled: true }, { key: 'b', value: '2', enabled: false }, { key: 's', value: '', type: 'secret' }] }));
  assert.equal(await runImportCommand(file, { dir }, io()), 0);
  assert.deepEqual(await L.loadEnvironment(dir, 'my-prod'), { base_url: 'http://a.test', taken: 'mine', a: '1', s: '' });
  assert.equal(await runImportCommand(file, { dir }, io()), 1, 'an existing environment is not replaced');
  for (const bad of ['{', '[]', '{"requests":[],"order":[]}', '{"a":1}', 'null']) assert.throws(() => L.parsePostman(bad), Error, bad);
});

test('TUI: environments, checks, saved values and uploads', async (t) => {
  const { url, seen } = await serve(t, (hit, res) => res.end('{"access_token":"tok-98765","ok":true}'));
  const dir = await workspace({
    vars: { base: 'http://127.0.0.1:1' },
    environments: { prod: { base: 'http://127.0.0.1:2' }, dev: { base: url } },
    requests: [
      req('Login', { save: { token: 'json.access_token' }, checks: ['status == 200', 'json.ok == false'] }),
      req('Use', { headers: { 'X-T': '{{token}}' } }),
      req('Up', { method: 'POST', form: [`f=@${path.join(dir0(), 'pic.txt')}`, 'password=hunter2'] }),
    ],
  });
  await fs.writeFile(path.join(dir0(), 'pic.txt'), 'PIC');
  const store = createAppStore({ dataDir: dir });
  await store.getState().load();
  const s = () => store.getState();
  const ui = render(React.createElement(App, { store }));
  const wait = async (check) => {
    for (let i = 0; i < 500 && !check(); i++) await delay(10);
    assert.ok(check(), `${check}\n${ui.lastFrame()}`);
  };
  try {
    await delay(30);
    assert.match(ui.lastFrame(), /env none/);
    ui.stdin.write('E');
    await wait(() => /env dev/.test(ui.lastFrame()));

    s().setCursor(1);
    await s().send();
    await wait(() => /1 of 2 checks failed/.test(s().status.text) && /✓ status == 200/.test(ui.lastFrame()) && /✗ json\.ok == false: got true/.test(ui.lastFrame()));
    assert.match(s().status.text, /saved \{\{token\}\}/);
    s().setCursor(2);
    await s().send();
    assert.equal(seen[1].headers['x-t'], 'tok-98765');
    assert.ok(!(await fs.readFile(path.join(dir, 'history.json'), 'utf8')).includes('tok-98765'));
    assert.ok(!ui.frames.join('').includes('tok-98765'));

    s().setCursor(3);
    s().setView('request');
    await wait(() => /password=\[REDACTED\]/.test(ui.lastFrame()));
    await s().send();
    assert.equal(s().mode, 'confirm');
    await wait(() => ui.lastFrame().replace(/\n/g, '').includes(`to ${url}? [y/N]`));
    assert.equal(seen.length, 2, 'asked before uploading');
    await s().answerConfirm(true);
    assert.match(seen[2].body, /PIC/);

    s().setCursor(5);
    assert.ok(s().selected().entry.request.form);
    await s().send();
    assert.match(s().status.text, /form can't be sent again/);
    s().openEditor();
    assert.deepEqual(s().editor.initial.form.split('\n'), ['f=@pic.txt', 'password=[REDACTED]']);
    s().cancelEditor();

    await s().cycleEnvironment();
    assert.equal(s().environment, 'prod');
    assert.equal(s().vars.token, undefined, 'a dev token does not go to prod');
  } finally {
    ui.unmount();
  }
});

let folder;
function dir0() {
  return folder;
}
test.before(async () => {
  folder = await tempDir();
});

test('TUI editor: form, checks and saved values are edited and validated', async () => {
  const dir = await workspace({ requests: [req('A', { method: 'POST', form: ['a=1'], checks: ['status == 200'], save: { t: 'json.t' } })] });
  const store = createAppStore({ dataDir: dir });
  await store.getState().load();
  const s = () => store.getState();
  s().setCursor(1);
  s().openEditor();
  const { initial } = s().editor;
  assert.deepEqual([initial.form, initial.checks, initial.save], ['a=1', 'status == 200', 't = json.t']);
  for (const [change, error] of [[{ checks: 'nope' }, /Invalid check/], [{ save: 'x' }, /Invalid line/], [{ form: 'x' }, /Invalid form/], [{ body: 'x' }, /either Body or Form/]]) {
    assert.equal(await s().saveEditor({ ...initial, ...change }), false);
    assert.match(s().status.text, error);
  }
  assert.ok(await s().saveEditor({ ...initial, checks: 'status == 200\n\njson.id exists' }));
  const [saved] = (await new L.CollectionStore(dir).list())[0].requests;
  assert.deepEqual([saved.form, saved.checks, saved.save], [['a=1'], ['status == 200', 'json.id exists'], { t: 'json.t' }]);
});
