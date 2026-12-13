import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** Starts an echo server on a random port. */
export async function startEchoServer() {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url.startsWith('/slow')) {
        setTimeout(() => res.end('late'), 500);
        return;
      }
      if (req.url.startsWith('/text')) {
        res.setHeader('content-type', 'text/plain');
        res.end('plain text');
        return;
      }
      res.statusCode = req.url.startsWith('/missing') ? 404 : 200;
      res.setHeader('content-type', 'application/json');
      res.setHeader('set-cookie', 'session=abc');
      res.end(
        JSON.stringify({
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: body || null,
          token: 'server-token',
        })
      );
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export async function tempDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'api-debugger-test-'));
}

export const delay = (ms) => new Promise((r) => setTimeout(r, ms));
