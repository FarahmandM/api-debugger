import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import express from 'express';
import fastify from 'fastify';
import axios from 'axios';
import { expressDebugger } from '../dist/middleware/express.js';
import fastifyDebugger, { fastifyDebugger as namedFastify } from '../dist/middleware/fastify.js';
import { createDebugAxios } from '../dist/middleware/axios.js';
import { loadHistory } from '../dist/index.js';
import { startEchoServer, tempDir, delay } from './helpers.js';

async function listen(app) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

async function waitFor(predicate, ms = 1000) {
  const end = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await delay(10);
  }
}

test('express: logs redacted request/response, honours excludePaths and exportJson', async () => {
  const logs = [];
  const exportFile = path.join(await tempDir(), 'express.json');
  const app = express();
  app.use(express.json());
  app.use(expressDebugger({ logger: (d) => logs.push(d), excludePaths: ['/health'], exportJson: exportFile }));
  app.get('/health', (_req, res) => res.json({ ok: true }));
  app.get('/healthy', (_req, res) => res.send('yes'));
  app.post('/login', (req, res) => res.status(401).json({ error: 'bad', token: 'tok', echo: req.body }));
  app.get('/buf', (_req, res) => res.end(Buffer.from('{"raw":1}')));

  const srv = await listen(app);
  try {
    await fetch(`${srv.url}/health`);
    await fetch(`${srv.url}/healthy`);
    await fetch(`${srv.url}/login?api_key=k`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer x' },
      body: JSON.stringify({ email: 'e', password: 'p' }),
    });
    await fetch(`${srv.url}/buf`);
    await waitFor(() => logs.length === 3);
  } finally {
    await srv.close();
  }

  assert.deepEqual(logs.map((l) => l.request.url.split('?')[0]), ['/healthy', '/login', '/buf']);
  const login = logs[1];
  assert.equal(login.request.method, 'POST');
  assert.equal(login.request.headers.authorization, '[REDACTED]');
  assert.equal(login.request.body.password, '[REDACTED]');
  assert.equal(login.request.body.email, 'e');
  assert.match(login.request.url, /api_key=%5BREDACTED%5D/);
  assert.equal(login.response.status, 401);
  assert.equal(login.response.statusText, 'Unauthorized');
  assert.equal(login.response.body.token, '[REDACTED]');
  assert.equal(login.response.body.echo.password, '[REDACTED]');
  assert.equal(logs[0].response.body, 'yes');
  assert.deepEqual(logs[2].response.body, { raw: 1 });

  await waitFor(() => true);
  await delay(50);
  const exported = await loadHistory(exportFile);
  assert.equal(exported.length, 3);
});

test('express: logErrorsOnly, maxBodySize and redact: false', async () => {
  const logs = [];
  const app = express();
  app.use(express.json());
  app.use(expressDebugger({ logger: (d) => logs.push(d), logErrorsOnly: true, maxBodySize: 10, redact: false }));
  app.get('/ok', (_req, res) => res.json({ fine: true }));
  app.get('/err', (_req, res) => res.status(500).json({ message: 'a long error message', token: 't' }));
  const srv = await listen(app);
  try {
    await fetch(`${srv.url}/ok`);
    await fetch(`${srv.url}/err`, { headers: { authorization: 'visible' } });
    await waitFor(() => logs.length === 1);
    await delay(30);
  } finally {
    await srv.close();
  }
  assert.equal(logs.length, 1);
  assert.equal(logs[0].response.status, 500);
  assert.match(logs[0].response.body, /BODY TOO LARGE/);
  assert.equal(logs[0].request.headers.authorization, 'visible');
});

test('fastify: plugin works across encapsulation and captures payloads', async () => {
  assert.equal(namedFastify, fastifyDebugger);
  const logs = [];
  const app = fastify();
  await app.register(fastifyDebugger, { logger: (d) => logs.push(d), excludePaths: ['/health'] });
  app.get('/health', async () => ({ ok: true }));
  // Routes in a child context must still be logged.
  await app.register(async (child) => {
    child.post('/login', async (req, reply) => {
      reply.status(201);
      return { token: 'tok', user: req.body.email };
    });
  });

  await app.inject({ method: 'GET', url: '/health' });
  await app.inject({
    method: 'POST',
    url: '/login?token=q',
    headers: { authorization: 'Bearer x' },
    payload: { email: 'e', password: 'p' },
  });
  await app.close();

  assert.equal(logs.length, 1);
  const [log] = logs;
  assert.equal(log.request.method, 'POST');
  assert.match(log.request.url, /token=%5BREDACTED%5D/);
  assert.equal(log.request.headers.authorization, '[REDACTED]');
  assert.equal(log.request.body.password, '[REDACTED]');
  assert.equal(log.response.status, 201);
  assert.equal(log.response.statusText, 'Created');
  assert.deepEqual(log.response.body, { token: '[REDACTED]', user: 'e' });
});

test('fastify: transformLog runs before redaction', async () => {
  const logs = [];
  const app = fastify();
  await app.register(fastifyDebugger, {
    logger: (d) => logs.push(d),
    transformLog: (d) => ({ ...d, request: { ...d.request, headers: { ...d.request.headers, 'x-api-key': 'added' } } }),
  });
  app.get('/', async () => 'hi');
  await app.inject({ method: 'GET', url: '/' });
  await app.close();
  assert.equal(logs[0].request.headers['x-api-key'], '[REDACTED]');
  assert.equal(logs[0].response.body, 'hi');
});

test('axios: logs responses, HTTP errors and network errors', async () => {
  const server = await startEchoServer();
  const logs = [];
  const api = createDebugAxios(axios.create({ baseURL: server.url }), { logger: (d) => logs.push(d) });
  try {
    await api.post('/items', { name: 'x', password: 'p' }, { headers: { 'x-api-key': 'k' }, params: { page: 2, token: 't' } });
    await assert.rejects(api.get('/missing'));
    await assert.rejects(createDebugAxios(axios.create(), { logger: (d) => logs.push(d) }).get('http://127.0.0.1:9/'));
  } finally {
    await server.close();
  }

  assert.equal(logs.length, 3);
  const [ok, missing, network] = logs;
  assert.equal(ok.request.method, 'POST');
  assert.equal(ok.request.url, `${server.url}/items?page=2&token=%5BREDACTED%5D`);
  assert.equal(ok.request.headers['x-api-key'], '[REDACTED]');
  assert.deepEqual(ok.request.body, { name: 'x', password: '[REDACTED]' });
  assert.equal(ok.response.status, 200);
  assert.equal(ok.response.body.token, '[REDACTED]');
  assert.equal(missing.response.status, 404);
  assert.equal(network.response.status, 0);
  assert.ok(network.error);
});

test('fastify: a transformLog that returns nothing keeps the original entry', async () => {
  const logs = [];
  const app = fastify({ logger: false });
  await app.register(fastifyDebugger, { logger: (d) => logs.push(d), transformLog: () => undefined });
  app.get('/', async () => 'hi');
  await app.inject({ method: 'GET', url: '/', headers: { authorization: 'Bearer abc123def456' } });
  await app.close();
  assert.equal(logs.length, 1);
  assert.equal(logs[0].request.headers.authorization, '[REDACTED]');
});
