import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { runRequestCommand } from '../dist/commands.js';
import { loadHistory } from '../dist/index.js';
import { startEchoServer, tempDir } from './helpers.js';

const BIN = fileURLToPath(new URL('../bin/api-debugger.js', import.meta.url));
let server;
before(async () => (server = await startEchoServer()));
after(() => server.close());

function io(stdin = '') {
  const out = [];
  const err = [];
  return {
    out,
    err,
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    readStdin: async () => stdin,
  };
}

const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

test('get prints status and redacts the URL', async () => {
  const o = io();
  const code = await runRequestCommand('GET', `${server.url}/a?token=secret`, {}, o);
  assert.equal(code, 0);
  const text = strip(o.out.join('\n'));
  assert.match(text, /GET .*token=%5BREDACTED%5D/);
  assert.match(text, /200 OK/);
  assert.doesNotMatch(text, /secret/);
});

test('post sends headers and JSON body, sets content-type, verbose shows redacted body', async () => {
  const o = io();
  const code = await runRequestCommand(
    'POST',
    `${server.url}/login`,
    { header: ['x-api-key: k'], data: '{"password":"p","email":"e"}', verbose: true },
    o
  );
  assert.equal(code, 0);
  const text = strip(o.out.join('\n'));
  assert.match(text, /x-api-key: \[REDACTED\]/);
  assert.match(text, /"password": "\[REDACTED\]"/);
  assert.match(text, /"content-type": "application\/json"/, 'server received the JSON content type');
});

test('--no-redact (redact: false) shows secrets', async () => {
  const o = io();
  await runRequestCommand('GET', `${server.url}/x`, { header: ['authorization: Bearer abc'], verbose: true, redact: false }, o);
  assert.match(strip(o.out.join('\n')), /authorization: Bearer abc/);
});

test('-d @file and -d @- read bodies; --raw prints only the body', async () => {
  const dir = await tempDir();
  const file = path.join(dir, 'body.json');
  await fs.writeFile(file, '{"from":"file"}');
  let o = io();
  await runRequestCommand('PUT', `${server.url}/f`, { data: `@${file}`, raw: true }, o);
  assert.equal(JSON.parse(o.out[0]).body, '{"from":"file"}');

  o = io('from stdin');
  await runRequestCommand('PATCH', `${server.url}/s`, { data: '@-', raw: true }, o);
  const echoed = JSON.parse(o.out[0]);
  assert.equal(echoed.body, 'from stdin');
  assert.match(echoed.headers['content-type'], /text\/plain/);
});

test('-o appends a redacted log; --fail returns 22 on 4xx; bad input returns 1', async () => {
  const dir = await tempDir();
  const out = path.join(dir, 'log.json');
  let o = io();
  assert.equal(await runRequestCommand('GET', `${server.url}/missing`, { output: out, fail: true, header: ['cookie: a=b'] }, o), 22);
  const [log] = await loadHistory(out);
  assert.equal(log.response.status, 404);
  assert.equal(log.request.headers.cookie, '[REDACTED]');

  o = io();
  assert.equal(await runRequestCommand('GET', `${server.url}/x`, { header: ['broken'] }, o), 1);
  assert.match(o.err.join(), /Invalid header/);
  assert.equal(await runRequestCommand('GET', 'http://127.0.0.1:9/', {}, io()), 1);
  assert.equal(await runRequestCommand('GET', `${server.url}/x`, { timeout: 'soon' }, io()), 1);
});

test('URLs without a scheme default to http and {{vars}} come from environment.json', async () => {
  const dir = await tempDir();
  await fs.writeFile(path.join(dir, 'environment.json'), JSON.stringify({ host: server.url.replace('http://', '') }));
  const o = io();
  assert.equal(await runRequestCommand('GET', '{{host}}/vars', { dir, raw: true }, o), 0);
  assert.equal(JSON.parse(o.out[0]).url, '/vars');
});

test('the binary runs subcommands and refuses the TUI without a terminal', async () => {
  const run = promisify(execFile);
  const { stdout } = await run(process.execPath, [BIN, 'get', `${server.url}/bin`, '--raw']);
  assert.equal(JSON.parse(stdout).url, '/bin');

  const { stdout: version } = await run(process.execPath, [BIN, '--version']);
  const pkg = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(version.trim(), pkg.version);

  await assert.rejects(run(process.execPath, [BIN]), (err) => {
    assert.equal(err.code, 1);
    assert.match(err.stderr, /needs a terminal/);
    return true;
  });
});
