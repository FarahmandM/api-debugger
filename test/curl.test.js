import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile, execFileSync } from 'node:child_process';
import React from 'react';
import { render } from 'ink-testing-library';
import { App } from '../dist/tui/App.js';
import { createAppStore } from '../dist/store/useAppStore.js';
import { clipboardCommands } from '../dist/tui/clipboard.js';
import { executeRequest, parseCurl, resolveRequest, toCurl } from '../dist/index.js';
import { tempDir, delay } from './helpers.js';

const req = (r) => ({ method: 'GET', url: 'https://a.test/', headers: {}, ...r });
const canRun = (() => {
  if (process.platform === 'win32') return false;
  try {
    execFileSync('curl', ['--version']);
    execFileSync('bash', ['--version']);
    return true;
  } catch {
    return false;
  }
})();

test('toCurl keeps environment variables as shell variables and masks other secrets', () => {
  const out = toCurl(
    req({
      method: 'POST',
      url: '{{base}}/x?api_key={{$env.KEY}}&token=lit&q=1',
      headers: { Authorization: 'Bearer {{$env.TOKEN}}', 'X-Api-Key': '{{key}}' },
      body: '{"password":"{{$env.PW}}","secret":"hunter2","n":1}',
    }),
    { vars: { base: 'https://a.test', key: 'hunter2' } }
  );
  assert.ok(!out.includes('hunter2') && !out.includes('=lit'), out);
  for (const part of [`api_key='"$KEY"'&`, `'Authorization: Bearer '"$TOKEN"`, `"password":"'"$PW"'"`, 'X-Api-Key: [REDACTED]']) {
    assert.ok(out.includes(part), `${part}\n${out}`);
  }
  assert.ok(toCurl(req({ headers: { 'X-Api-Key': 'hunter2' } }), { redact: false }).includes('hunter2'));
});

test('toCurl: a value from environment.json cannot turn into a shell variable', () => {
  const out = toCurl(req({ headers: { 'X-A': '{{v}}' } }), { vars: { v: '{{$env.SECRET}} $SECRET "$(id)"' } });
  assert.ok(out.includes(`'X-A: {{$env.SECRET}} $SECRET "$(id)"'`), out);
  assert.ok(toCurl(req({ headers: { 'X-A': '{{$env.A-B}}' } })).includes(`'X-A: {{$env.A-B}}'`));
});

test('toCurl → bash → curl sends the same request as API Debugger, and parseCurl reads it back', { skip: !canRun }, async (t) => {
  const seen = [];
  const server = http.createServer((r, res) => {
    const chunks = [];
    r.on('data', (c) => chunks.push(c));
    r.on('end', () => {
      const h = r.headers;
      seen.push({ method: r.method, url: r.url, x: h['x-note'], type: h['content-type'], body: Buffer.concat(chunks).toString() });
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const env = { ...process.env, NOTE: `it's "$HOME" \\ *` };
  const cases = [
    req({ url: `${base}/a?x=1&y=[1]{2}` }),
    req({ url: `${base}/a`, headers: { 'X-Note': '{{$env.NOTE}}!' } }),
    req({ method: 'HEAD', url: base }),
    req({ method: 'DELETE', url: `${base}/d` }),
    req({ method: 'POST', url: base, body: `@it's "q" $HOME \`id\` $(id) \\n !! é😀\nline 2\t` }),
    req({ method: 'PUT', url: base, headers: { 'Content-Type': 'application/json' }, body: '{"a":"\u001b[201~\u0007\r\u0085\\\\x"}' }),
  ];
  for (const request of cases) {
    const command = toCurl(request, { redact: false });
    // eslint-disable-next-line no-control-regex
    assert.doesNotMatch(command, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
    await new Promise((resolve, reject) =>
      execFile('bash', ['-c', command.replace('curl ', 'curl -sS --noproxy "*" ')], { env }, (e) => (e ? reject(e) : resolve()))
    );
    const filled = resolveRequest(request, {}, env);
    await executeRequest(filled.url, { method: filled.method, headers: filled.headers, body: filled.body });
    const [viaCurl, viaApp] = seen.splice(0);
    assert.deepEqual(viaCurl, viaApp, command);

    const back = parseCurl(command).request;
    assert.equal(back.url, request.url);
    assert.equal(back.method, request.method);
    assert.equal(back.body, request.body);
    for (const [k, v] of Object.entries(request.headers)) assert.equal(back.headers[k], v);
  }
});

test('parseCurl reads commands from browsers and documentation', () => {
  const chrome = parseCurl(`curl 'https://a.test/api' \\
  -H 'accept: */*' \\
  -H 'accept-encoding: gzip, br, zstd' \\
  -b 'sid=1; x=2' \\
  -H 'content-length: 9' \\
  --data-raw $'{"a":"it\\'s \\u0021 \\ud83d\\ude00 \\xc3\\xa9"}' \\
  --compressed ;
curl 'https://b.test/'`);
  assert.deepEqual(chrome.request, {
    method: 'POST',
    url: 'https://a.test/api',
    headers: { accept: '*/*', Cookie: 'sid=1; x=2', 'content-type': 'application/x-www-form-urlencoded' },
    body: `{"a":"it's ! 😀 é"}`,
  });
  assert.deepEqual(chrome.notes, []);

  const cmd = parseCurl('curl ^"https://a.test/?a=1^&b=^%^20^" ^\r\n  -H ^"content-type: application/json^" ^\r\n  --data-raw ^"^{^\\^"a^\\^":^\\^"$HOME^\\^"^}^"');
  assert.deepEqual(cmd.request, {
    method: 'POST',
    url: 'https://a.test/?a=1&b=%20',
    headers: { 'content-type': 'application/json' },
    body: '{"a":"$HOME"}',
  });

  const docs = parseCurl('$ curl -sSLXPATCH "https://a.test/$ID" -H "Authorization: Bearer ${TOKEN}" --json \'{"a":1}\' | jq .');
  assert.equal(docs.request.method, 'PATCH');
  assert.equal(docs.request.url, 'https://a.test/{{$env.ID}}');
  assert.deepEqual(docs.request.headers, {
    Authorization: 'Bearer {{$env.TOKEN}}', 'content-type': 'application/json', accept: 'application/json',
  });

  const get = parseCurl(`curl -G https://a.test/s?x=1 -d a=1 --data-urlencode 'q=a b&{{v}}' -u ada:pw -o out.json 2>/dev/null`);
  assert.equal(get.request.url, 'https://a.test/s?x=1&a=1&q=a+b%26{{v}}');
  assert.equal(get.request.method, 'GET');
  assert.equal(get.request.headers.authorization, `Basic ${Buffer.from('ada:pw').toString('base64')}`);
  assert.equal(parseCurl('curl -I a.test').request.method, 'HEAD');
  assert.equal(parseCurl('curl http://a.test/?a=1&b=2').request.url, 'http://a.test/?a=1&b=2');
});

test('parseCurl says what it leaves out, and refuses what it cannot represent', () => {
  assert.match(parseCurl('curl -k -x http://p a.test -d @secret.txt').notes.join(), /secret\.txt.*|insecure/);
  assert.equal(parseCurl('curl -k -x http://p a.test -d @secret.txt').notes.length, 3);
  for (const [text, error] of [
    ['wget http://a', /not a curl/], ['', /not a curl/], ['curl', /no URL/], ["curl 'http://a", /unclosed/], ["curl $'http://a", /unclosed/],
    ['curl "http://a/$(id)"', /another command/], ['curl http://a/`id`', /another command/], ['curl -T f http://a', /-T/], ['curl -F a=1 -d b http://a', /both/], ['curl a -H', /needs a value/],
  ]) assert.throws(() => parseCurl(text), error, text);
  const start = performance.now();
  for (const unit of ["$'\\x", '\\', '"$A', ' -H a:b', '^"', '{{', '-']) {
    try { parseCurl(`curl ${unit.repeat(20000)}`); } catch { /* only the time matters */ }
  }
  assert.ok(performance.now() - start < 3000);
});

test('forms go to curl and back', () => {
  const request = req({ method: 'POST', headers: { 'Content-Type': 'multipart/form-data' }, form: ['title=a;type=b', 'password=hunter2', 'key={{$env.KEY}}', 'file=@"./a;b.png";type=image/png'] });
  const out = toCurl(request);
  assert.ok(!out.includes('hunter2') && !out.includes('Content-Type') && !out.includes('-X'), out);
  assert.ok(out.includes(`--form-string 'key='"$KEY"`) && out.includes(`-F 'file=@"./a;b.png";type=image/png'`), out);
  const back = parseCurl(toCurl(request, { redact: false })).request;
  assert.deepEqual(back.form, request.form);
  assert.equal(back.method, 'POST');
  assert.deepEqual(parseCurl(`curl http://a -F 'x=1;type=text/plain' -F f=@a.txt -H 'content-type: multipart/form-data; boundary=x'`).request, {
    method: 'POST', url: 'http://a', headers: {}, form: ['x=1', 'f=@a.txt'],
  });
  assert.match(parseCurl('curl http://a -F x=<secret').notes[0], /paste its content/);
});

test('clipboard: programs by system, none over SSH', () => {
  assert.deepEqual(clipboardCommands('darwin', {}), [['/usr/bin/pbcopy']]);
  assert.deepEqual(clipboardCommands('win32', { SystemRoot: 'C:\\Windows' }), [['C:\\Windows\\System32\\clip.exe']]);
  assert.equal(clipboardCommands('linux', { DISPLAY: ':0' })[0][0], 'xclip');
  assert.deepEqual(clipboardCommands('darwin', { SSH_CONNECTION: '1' }), []);
});

test('TUI: F5 copies with secrets masked until F9, F6 imports into the editor', async () => {
  const copied = [];
  const store = createAppStore({ dataDir: await tempDir(), copy: async (text) => (copied.push(text), 'copied') });
  await store.getState().load();
  store.setState({
    collections: [{ id: 'c', name: 'Api', requests: [{ id: 'r', name: 'r', method: 'GET', url: 'https://a.test', headers: { authorization: 'Bearer s3cret' } }] }],
    cursor: 1,
  });
  const ui = render(React.createElement(App, { store }));
  const wait = async (fn) => {
    for (let i = 0; i < 500 && !fn(); i++) await delay(10);
    assert.ok(fn(), ui.lastFrame());
  };
  try {
    await delay(30);
    ui.stdin.write('\x1b[15~');
    await wait(() => copied.length === 1);
    assert.ok(!copied[0].includes('s3cret'));
    await wait(() => /secrets masked/.test(store.getState().status?.text));
    ui.stdin.write('9');
    await wait(() => !store.getState().redact);
    ui.stdin.write('5');
    await wait(() => copied.length === 2);
    assert.ok(copied[1].includes('s3cret'));

    ui.stdin.write('6');
    await wait(() => /Import cURL/.test(ui.lastFrame()));
    ui.stdin.write('nope');
    await wait(() => /nope/.test(ui.lastFrame()));
    ui.stdin.write('\x1bOQ');
    await wait(() => /not a curl command/.test(ui.lastFrame()));
    ui.stdin.write('\x15');
    ui.stdin.write("curl 'https://b.test/users' \\\r\n\t-H 'X-A: 1' \\\r\n  -d 'a=1' -k");
    await wait(() => /-k/.test(ui.lastFrame()));
    ui.stdin.write('\x1bOQ');
    await wait(() => /New request/.test(ui.lastFrame()) && /insecure/.test(ui.lastFrame()));
    ui.stdin.write('\x1bOQ');
    await wait(() => store.getState().collections[0].requests.length === 2);
    const { id, ...saved } = store.getState().collections[0].requests[1];
    assert.deepEqual(saved, {
      name: 'POST /users', method: 'POST', url: 'https://b.test/users',
      headers: { 'X-A': '1', 'content-type': 'application/x-www-form-urlencoded' }, body: 'a=1',
    });
  } finally {
    ui.unmount();
  }
});
