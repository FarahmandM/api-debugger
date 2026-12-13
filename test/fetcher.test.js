import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { executeRequest } from '../dist/index.js';
import { startEchoServer } from './helpers.js';

let server;
before(async () => (server = await startEchoServer()));
after(() => server.close());

test('executeRequest captures request and parsed JSON response', async () => {
  const { data, error } = await executeRequest(`${server.url}/echo`, {
    method: 'post',
    headers: { 'content-type': 'application/json', 'x-api-key': 'k' },
    body: JSON.stringify({ a: 1 }),
  });
  assert.equal(error, undefined);
  assert.equal(data.request.method, 'POST');
  assert.deepEqual(data.request.body, { a: 1 });
  assert.equal(data.request.headers['x-api-key'], 'k', 'executeRequest itself does not redact');
  assert.equal(data.response.status, 200);
  assert.equal(data.response.body.method, 'POST');
  assert.equal(data.response.body.body, '{"a":1}');
  assert.equal(typeof data.timestamp, 'string');
  assert.ok(data.duration >= 0);
});

test('executeRequest keeps plain-text bodies as strings', async () => {
  const { data } = await executeRequest(`${server.url}/text`);
  assert.equal(data.response.body, 'plain text');
});

test('executeRequest reports network errors instead of throwing', async () => {
  const { data, error } = await executeRequest('http://127.0.0.1:9/');
  assert.ok(error);
  assert.equal(data.response.status, 0);
  assert.equal(data.response.statusText, 'Network Error');
  assert.ok(data.error);
});

test('executeRequest honours timeout', async () => {
  const { error } = await executeRequest(`${server.url}/slow`, { timeout: 50 });
  assert.ok(error);
  assert.match(error.message, /abort|timeout/i);
});

test('executeRequest accepts a custom fetch', async () => {
  const fake = async () => new Response('{"ok":true}', { status: 201, statusText: 'Created' });
  const { data } = await executeRequest('http://example.invalid/', { fetch: fake });
  assert.equal(data.response.status, 201);
  assert.deepEqual(data.response.body, { ok: true });
});
