import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  redactHeaders,
  redactBody,
  redactUrl,
  redactLog,
  containsRedacted,
  normalizeHeaders,
  parseHeaderLines,
  formatHeaderLines,
  interpolate,
  resolveRequest,
  getStatusText,
  slugify,
  formatLog,
} from '../dist/index.js';
import { limitBody, toLoggableBody } from '../dist/core/body.js';

test('redactHeaders masks sensitive headers in any case and spelling', () => {
  const out = redactHeaders({
    Authorization: 'Bearer x',
    'X-API-KEY': 'k',
    x_auth_token: 't',
    Cookie: 'a=b',
    'X-CSRF-Token': 'c',
    'Content-Type': 'application/json',
    'X-Request-Id': 'req-1',
  });
  assert.equal(out.Authorization, '[REDACTED]');
  assert.equal(out['X-API-KEY'], '[REDACTED]');
  assert.equal(out.x_auth_token, '[REDACTED]');
  assert.equal(out.Cookie, '[REDACTED]');
  assert.equal(out['X-CSRF-Token'], '[REDACTED]');
  assert.equal(out['Content-Type'], 'application/json');
  assert.equal(out['X-Request-Id'], 'req-1');
});

test('redactBody masks nested fields, camelCase and snake_case, without mutating input', () => {
  const input = {
    user: { email: 'a@b.c', password: 'p', apiKey: 'k', profile: { clientSecret: 's' } },
    items: [{ refreshToken: 'r', id: 1 }],
    author: 'kept',
    max_tokens: 100,
    token_type: 'bearer',
  };
  const out = redactBody(input);
  assert.equal(out.user.password, '[REDACTED]');
  assert.equal(out.user.apiKey, '[REDACTED]');
  assert.equal(out.user.profile.clientSecret, '[REDACTED]');
  assert.equal(out.items[0].refreshToken, '[REDACTED]');
  assert.equal(out.items[0].id, 1);
  assert.equal(out.user.email, 'a@b.c');
  assert.equal(out.author, 'kept');
  assert.equal(out.max_tokens, 100);
  assert.equal(out.token_type, 'bearer');
  assert.equal(input.user.password, 'p', 'input must not be mutated');
});

test('redactBody handles JSON strings, form bodies, primitives and cycles', () => {
  assert.equal(redactBody('{"password":"p","a":1}'), '{"password":"[REDACTED]","a":1}');
  assert.equal(redactBody('user=bob&password=hunter2'), 'user=bob&password=%5BREDACTED%5D');
  assert.equal(redactBody('just text'), 'just text');
  assert.equal(redactBody(42), 42);
  assert.equal(redactBody(undefined), undefined);
  const cyclic = { a: 1 };
  cyclic.self = cyclic;
  assert.equal(redactBody(cyclic).self, '[Circular]');
});

test('redactUrl masks sensitive query parameters only', () => {
  assert.equal(
    redactUrl('https://x.io/p?api_key=abc&page=2&access_token=t#frag'),
    'https://x.io/p?api_key=%5BREDACTED%5D&page=2&access_token=%5BREDACTED%5D#frag'
  );
  assert.equal(redactUrl('https://x.io/p'), 'https://x.io/p');
  assert.ok(containsRedacted(redactUrl('https://x.io/?token=1')));
});

test('redactLog redacts request and response', () => {
  const log = redactLog({
    request: { method: 'GET', url: 'http://x/?token=1', headers: { authorization: 'a' }, body: { password: 'p' } },
    response: { status: 200, statusText: 'OK', headers: { 'set-cookie': 's' }, body: { token: 't' } },
    duration: 1,
    timestamp: new Date().toISOString(),
  });
  assert.equal(log.request.headers.authorization, '[REDACTED]');
  assert.equal(log.request.body.password, '[REDACTED]');
  assert.equal(log.response.headers['set-cookie'], '[REDACTED]');
  assert.equal(log.response.body.token, '[REDACTED]');
  assert.ok(log.request.url.includes('REDACTED'));
});

test('normalizeHeaders accepts Headers, tuples, node headers and axios-like objects', () => {
  assert.deepEqual(normalizeHeaders(new Headers({ A: '1' })), { a: '1' });
  assert.deepEqual(normalizeHeaders([['a', '1']]), { a: '1' });
  assert.deepEqual(normalizeHeaders({ a: ['1', '2'], b: 3, c: undefined, common: { x: 1 } }), { a: '1, 2', b: '3' });
  assert.deepEqual(normalizeHeaders({ toJSON: () => ({ z: 'y' }) }), { z: 'y' });
  assert.deepEqual(normalizeHeaders(undefined), {});
});

test('parseHeaderLines / formatHeaderLines round-trip and reject garbage', () => {
  const headers = parseHeaderLines(['Accept: application/json', '', '  X-Url: http://a:b ']);
  assert.deepEqual(headers, { Accept: 'application/json', 'X-Url': 'http://a:b' });
  assert.deepEqual(parseHeaderLines(formatHeaderLines(headers)), headers);
  assert.throws(() => parseHeaderLines(['nocolon']), /Invalid header/);
});

test('interpolate fills variables and env, leaving unknown placeholders', () => {
  assert.equal(interpolate('{{base}}/u/{{ id }}?k={{$env.KEY}}&x={{nope}}', { base: 'http://h', id: '7' }, { KEY: 'v' }), 'http://h/u/7?k=v&x={{nope}}');
  const r = resolveRequest({ id: '1', name: 'n', method: 'GET', url: '{{a}}', headers: { h: '{{a}}' }, body: '{{a}}' }, { a: 'X' }, {});
  assert.equal(r.url, 'X');
  assert.equal(r.headers.h, 'X');
  assert.equal(r.body, 'X');
});

test('body helpers', () => {
  assert.deepEqual(toLoggableBody('{"a":1}'), { a: 1 });
  assert.deepEqual(toLoggableBody(Buffer.from('{"a":1}')), { a: 1 });
  assert.deepEqual(toLoggableBody(new URLSearchParams('a=1')), { a: '1' });
  assert.equal(toLoggableBody(''), undefined);
  assert.equal(limitBody('x'.repeat(20), 10), '[BODY TOO LARGE - 20 bytes]');
  assert.equal(limitBody('short', 10), 'short');
});

test('misc helpers', () => {
  assert.equal(getStatusText(404), 'Not Found');
  assert.equal(getStatusText(0), 'Network Error');
  assert.equal(slugify('My API: v2!'), 'my-api-v2');
  assert.equal(slugify('***'), 'collection');
});

test('formatLog shows bodies only in verbose mode and redacts by default', () => {
  const log = {
    request: { method: 'POST', url: 'http://x', headers: { authorization: 'secret' }, body: { a: 1 } },
    response: { status: 201, statusText: 'Created', headers: {}, body: { ok: true } },
    duration: 5,
    timestamp: new Date().toISOString(),
  };
  const plain = formatLog(log);
  assert.match(plain, /POST http:\/\/x/);
  assert.match(plain, /201 Created/);
  assert.doesNotMatch(plain, /authorization/);
  const verbose = formatLog(log, { verbose: true });
  assert.match(verbose, /authorization: \[REDACTED\]/);
  assert.match(verbose, /"ok": true/);
  assert.match(formatLog(log, { verbose: true, redact: false }), /authorization: secret/);
});
