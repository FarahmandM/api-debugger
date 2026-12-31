import { test } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as L from '../dist/index.js';
import { loadTlsFetch } from '../dist/core/tls.js';
import { runCollectionCommand, runRequestCommand } from '../dist/commands.js';
import { tempDir } from './helpers.js';

const dir = fileURLToPath(new URL('./fixtures/', import.meta.url));
const f = (name) => path.join(dir, name);

async function serve(t, handler) {
  const [key, cert, ca] = await Promise.all(['server.key', 'server.pem', 'ca.pem'].map((n) => fs.readFile(f(n))));
  const seen = [];
  const server = https.createServer({ key, cert, ca, requestCert: true, rejectUnauthorized: false }, (req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.push({ client: req.socket.getPeerCertificate()?.subject?.CN, url: req.url, type: req.headers['content-type'], body: Buffer.concat(chunks).toString() });
      if (handler?.(req, res)) return;
      res.setHeader('set-cookie', ['a=1', 'b=2']);
      res.setHeader('content-type', 'application/json');
      res.end('{"ok":true}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `https://localhost:${server.address().port}`, seen };
}

test('a company certificate authority is trusted only when given', async (t) => {
  const api = await serve(t);
  const refused = await L.executeRequest(api.url);
  assert.ok(refused.error);
  const tlsFetch = await loadTlsFetch({ cacert: [f('ca.pem')] });
  const { data, error } = await L.executeRequest(api.url, { fetch: tlsFetch });
  assert.equal(error, undefined);
  assert.deepEqual(data.response.body, { ok: true });
  assert.equal(api.seen[0].client, undefined, 'no client certificate');
  // The name in the certificate is still checked.
  const other = await L.executeRequest(api.url.replace('localhost', '127.0.0.2'), { fetch: tlsFetch });
  assert.ok(other.error);

  const err = [];
  assert.equal(await runRequestCommand('GET', api.url, {}, { stdout() {}, stderr: (s) => err.push(s) }), 1);
  assert.match(err.join('\n'), /--cacert/);
});

test('the client certificate goes to its hosts only, also on redirects', async (t) => {
  const other = await serve(t);
  const api = await serve(t, (req, res) => req.url === '/away' && res.writeHead(307, { location: `${other.url}/x` }).end());
  const base = { cacert: [f('ca.pem')], certHost: [api.url] };
  for (const [files, pass] of [
    [{ cert: f('client.pem'), key: f('client.key') }],
    [{ cert: f('client.p12') }, 'test-pass'],
    [{ cert: f('client.pem'), key: f('client-encrypted.key') }, 'test-pass'],
  ]) {
    if (pass) process.env.API_DEBUGGER_KEY_PASSPHRASE = pass;
    const tlsFetch = await loadTlsFetch({ ...base, ...files });
    delete process.env.API_DEBUGGER_KEY_PASSPHRASE;
    const { error } = await L.executeRequest(`${api.url}/`, { fetch: tlsFetch });
    assert.equal(error, undefined, String(error));
    assert.equal(api.seen.at(-1).client, 'client');
    const { data } = await L.executeRequest(`${api.url}/away`, { fetch: tlsFetch });
    assert.equal(data.response.status, 200);
    assert.deepEqual([other.seen.at(-1).url, other.seen.at(-1).client], ['/x', undefined]);
    // Also when fetch follows the redirect itself.
    assert.equal((await tlsFetch(`${api.url}/away`)).status, 200);
    assert.equal(other.seen.at(-1).client, undefined);
  }
});

test('bodies, forms, cookies and timeouts work the same', async (t) => {
  const api = await serve(t, (req) => req.url === '/hang');
  const tlsFetch = await loadTlsFetch({ cacert: [f('ca.pem')] });
  const jar = new L.CookieJar();
  await L.executeRequest(api.url, { method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json' }, fetch: tlsFetch, cookies: jar });
  assert.equal(api.seen[0].body, '{"a":1}');
  assert.equal(jar.size, 2);
  const file = path.join(await tempDir(), 'a.txt');
  await fs.writeFile(file, 'file-content');
  const body = await L.buildFormData([{ name: 'x', value: 'y' }, { name: 'f', file }]);
  const { error } = await L.executeRequest(api.url, { method: 'POST', body, fetch: tlsFetch });
  assert.equal(error, undefined, String(error));
  assert.match(api.seen[1].type, /^multipart\/form-data; boundary=/);
  assert.ok(api.seen[1].body.includes('file-content') && api.seen[1].body.includes('name="x"'));
  const slow = await L.executeRequest(`${api.url}/hang`, { timeout: 100, fetch: tlsFetch });
  assert.match(slow.error.message, /aborted/i);
});

test('mistakes are explained before anything is sent', async (t) => {
  const cert = f('client.pem');
  const key = f('client.key');
  for (const [files, message] of [
    [{ cert, key }, /--cert-host/], [{ key }, /--key needs --cert/], [{ certHost: ['a.test'] }, /needs --cert/],
    [{ cert, key, certHost: ['http://a.test'] }, /invalid certificate host/], [{ cert, key, certHost: ['*.a.test'] }, /invalid certificate host/],
    [{ cert, certHost: ['a.test'] }, /can't use the certificate/], [{ cert: f('client.p12'), certHost: ['a.test'] }, /passphrase/],
    [{ cert, key: f('client-encrypted.key'), certHost: ['a.test'] }, /passphrase/],
    [{ cacert: [key] }, /not a PEM certificate/], [{ cacert: [f('none.pem')] }, /no such file/],
  ]) await assert.rejects(loadTlsFetch(files), message, JSON.stringify(files));
  assert.equal(await loadTlsFetch({ cacert: [], certHost: [] }), undefined);

  // The run command and a one-off request, where the typed host gets it.
  const api = await serve(t);
  const data = await tempDir();
  await new L.CollectionStore(data).save({ id: 'c', name: 'c', requests: [{ id: '1', name: 'A', method: 'GET', url: api.url, headers: {} }] });
  const io = { stdout() {}, stderr() {} };
  const tls = { cacert: [f('ca.pem')], cert, key };
  assert.equal(await runCollectionCommand('c', { dir: data, ...tls }, io), 1);
  assert.equal(api.seen.length, 0);
  assert.equal(await runCollectionCommand('c', { dir: data, ...tls, certHost: [api.url] }, io), 0);
  assert.equal(await runRequestCommand('GET', api.url, { dir: data, ...tls }, io), 0);
  assert.deepEqual(api.seen.map((s) => s.client), ['client', 'client']);
  await fs.writeFile(path.join(data, 'environment.json'), JSON.stringify({ base: api.url }));
  assert.equal(await runRequestCommand('GET', '{{base}}/', { dir: data, ...tls }, io), 1, 'a host from a variable must be named');
});
