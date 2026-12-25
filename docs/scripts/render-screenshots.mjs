// Renders the real TUI with sample data and writes SVG "screenshots" to
// docs/public. Run from the repository root after `npm run build`:
//   FORCE_COLOR=1 node docs/scripts/render-screenshots.mjs
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { render } from 'ink-testing-library';
import { App } from '../../dist/tui/App.js';
import { createAppStore } from '../../dist/store/useAppStore.js';
import { CollectionStore } from '../../dist/index.js';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const COLS = 100;
// ink-testing-library reports 100 columns; the TUI falls back to 30 rows.

// ---------------------------------------------------------------- sample app
// Work inside a temp folder so the title bar shows the default `.api-debugger`
// and nothing (history included) is written to the repository.
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'api-debugger-shots-'));
process.chdir(tmp);
const dir = '.api-debugger';
const store = new CollectionStore(dir);
const posts = await store.create('JSONPlaceholder');
await store.save({
  ...posts,
  requests: [
    { id: 'list', name: 'List posts', method: 'GET', url: '{{base}}/posts?_limit=5', headers: { Accept: 'application/json' } },
    { id: 'get', name: 'Get post 1', method: 'GET', url: '{{base}}/posts/1', headers: {} },
    {
      id: 'create',
      name: 'Create post',
      method: 'POST',
      url: '{{base}}/posts',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer {{$env.API_TOKEN}}' },
      body: '{\n  "title": "Hello",\n  "body": "From api-debugger",\n  "userId": 1\n}',
    },
    { id: 'delete', name: 'Delete post 1', method: 'DELETE', url: '{{base}}/posts/1', headers: {} },
  ],
});
const auth = await store.create('Auth');
await store.save({
  ...auth,
  requests: [
    { id: 'login', name: 'Login', method: 'POST', url: '{{base}}/login', headers: {}, body: '{"email":"ada@example.com","password":"hunter2"}' },
  ],
});
await fs.writeFile(path.join(dir, 'environment.json'), JSON.stringify({ base: 'https://jsonplaceholder.typicode.com' }));
process.env.API_TOKEN = 'live-secret-token';

const fakeFetch = async (url, init) => {
  const method = init?.method ?? 'GET';
  const status = method === 'POST' ? 201 : 200;
  const body =
    method === 'POST'
      ? { title: 'Hello', body: 'From api-debugger', userId: 1, id: 101, token: 'returned-session-token' }
      : [{ userId: 1, id: 1, title: 'sunt aut facere repellat provident' }];
  return new Response(JSON.stringify(body), {
    status,
    statusText: status === 201 ? 'Created' : 'OK',
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'set-cookie': 'session=abc123; HttpOnly',
      'x-powered-by': 'Express',
      'cache-control': 'no-cache',
    },
  });
};

const app = createAppStore({ dataDir: dir, fetch: fakeFetch });
await app.getState().load();

const ui = render(React.createElement(App, { store: app }));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const press = async (...keys) => {
  for (const k of keys) {
    ui.stdin.write(k);
    await delay(25);
  }
};
const DOWN = '\x1b[B';
const F2 = '\x1bOQ';
const F4 = '\x1bOS';
const ESC = '\x1b';

const select = async (name) => {
  const index = app.getState().tree().findIndex((t) => t.type === 'request' && t.request.name === name);
  app.getState().setCursor(index);
  await delay(30);
};
const until = async (fn) => {
  while (!fn()) await delay(10);
  await delay(60);
};

await delay(50);
await select('Get post 1');
await press(F2);
await until(() => app.getState().history.length === 1);
await select('Create post');
await press(F2);
await until(() => app.getState().mode === 'confirm');
await press('y'); // yes, send $API_TOKEN
await until(() => app.getState().history.length === 2);

const shots = {};
shots.response = ui.lastFrame();
await press('\x1bOR'); // F3: Response -> Headers
shots.headers = ui.lastFrame();
await press(F4);
await delay(60);
shots.editor = ui.lastFrame();
await press(ESC);
ui.unmount();

// ------------------------------------------------------------ ANSI -> SVG
const PALETTE = {
  30: '#1e293b', 31: '#f87171', 32: '#4ade80', 33: '#facc15', 34: '#60a5fa', 35: '#c084fc', 36: '#22d3ee', 37: '#e2e8f0',
  90: '#64748b', 91: '#fca5a5', 92: '#86efac', 93: '#fde047', 94: '#93c5fd', 95: '#d8b4fe', 96: '#67e8f9', 97: '#f8fafc',
};
const FG = '#cbd5e1';
const BG = '#0f172a';

function parse(frame) {
  const lines = [];
  const style = { fg: null, bg: null, bold: false, dim: false, inverse: false, underline: false };
  for (const line of frame.split('\n')) {
    const cells = [];
    const re = /\x1b\[([\d;]*)m|([^\x1b]+)/g;
    let m;
    while ((m = re.exec(line))) {
      if (m[2] !== undefined) {
        for (const ch of m[2]) cells.push({ ch, ...style });
        continue;
      }
      const codes = m[1] === '' ? [0] : m[1].split(';').map(Number);
      for (const c of codes) {
        if (c === 0) Object.assign(style, { fg: null, bg: null, bold: false, dim: false, inverse: false, underline: false });
        else if (c === 1) style.bold = true;
        else if (c === 2) style.dim = true;
        else if (c === 22) Object.assign(style, { bold: false, dim: false });
        else if (c === 4) style.underline = true;
        else if (c === 24) style.underline = false;
        else if (c === 7) style.inverse = true;
        else if (c === 27) style.inverse = false;
        else if (c === 39) style.fg = null;
        else if (c === 49) style.bg = null;
        else if ((c >= 30 && c <= 37) || (c >= 90 && c <= 97)) style.fg = PALETTE[c];
        else if ((c >= 40 && c <= 47) || (c >= 100 && c <= 107)) style.bg = PALETTE[c - 10];
      }
    }
    lines.push(cells);
  }
  return lines;
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function toSvg(frame, title) {
  const CW = 8.4;
  const LH = 18;
  const PAD = 16;
  const BAR = 30;
  const lines = parse(frame);
  const width = Math.round(COLS * CW + PAD * 2);
  const height = Math.round(lines.length * LH + PAD * 2 + BAR);
  const parts = [];
  lines.forEach((cells, row) => {
    const y = BAR + PAD + row * LH;
    let i = 0;
    while (i < cells.length) {
      const c = cells[i];
      const key = JSON.stringify({ ...c, ch: undefined });
      let j = i;
      let text = '';
      while (j < cells.length && JSON.stringify({ ...cells[j], ch: undefined }) === key) text += cells[j++].ch;
      let fg = c.fg ?? FG;
      let bg = c.bg;
      if (c.inverse) [fg, bg] = [bg ?? BG, c.fg ?? FG];
      const x = PAD + i * CW;
      if (bg) parts.push(`<rect x="${x.toFixed(1)}" y="${y}" width="${(text.length * CW).toFixed(1)}" height="${LH}" fill="${bg}"/>`);
      // Place every word at its own column so fonts of any width stay on the grid.
      const word = /\S+/g;
      let w;
      while ((w = word.exec(text))) {
        const attrs = [
          `x="${(x + w.index * CW).toFixed(1)}"`,
          `y="${y + 13}"`,
          `fill="${fg}"`,
          `textLength="${(w[0].length * CW).toFixed(1)}"`,
          'lengthAdjust="spacingAndGlyphs"',
          c.bold ? 'font-weight="700"' : '',
          c.dim ? 'opacity="0.55"' : '',
        ].filter(Boolean);
        parts.push(`<text ${attrs.join(' ')}>${esc(w[0])}</text>`);
      }
      if (c.underline && text.trim()) {
        parts.push(`<rect x="${x.toFixed(1)}" y="${y + 15}" width="${(text.length * CW).toFixed(1)}" height="1" fill="${fg}"/>`);
      }
      i = j;
    }
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(title)}">
<title>${esc(title)}</title>
<rect width="${width}" height="${height}" rx="10" fill="${BG}"/>
<rect width="${width}" height="${BAR}" rx="10" fill="#1e293b"/>
<rect y="${BAR - 10}" width="${width}" height="10" fill="#1e293b"/>
<circle cx="20" cy="15" r="6" fill="#f87171"/><circle cx="40" cy="15" r="6" fill="#facc15"/><circle cx="60" cy="15" r="6" fill="#4ade80"/>
<text x="${width / 2}" y="20" fill="#94a3b8" font-size="13" text-anchor="middle" font-family="system-ui, sans-serif">api-debugger</text>
<g font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, 'DejaVu Sans Mono', 'Liberation Mono', monospace" font-size="14" xml:space="preserve">
${parts.join('\n')}
</g>
</svg>
`;
}

const titles = {
  response: 'API Debugger TUI showing a collection tree and a 201 response with a masked token',
  headers: 'API Debugger TUI showing response headers with a masked cookie',
  editor: 'API Debugger request editor',
};
for (const [name, frame] of Object.entries(shots)) {
  await fs.writeFile(path.join(OUT, `tui-${name}.svg`), toSvg(frame, titles[name]));
  console.log(`wrote docs/public/tui-${name}.svg`);
}
await fs.rm(tmp, { recursive: true, force: true });
