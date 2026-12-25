import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import React from 'react';
import { render } from 'ink-testing-library';
import { App } from '../dist/tui/App.js';
import { createAppStore } from '../dist/store/useAppStore.js';
import { parseKeys } from '../dist/tui/keys.js';
import { editText } from '../dist/tui/textEdit.js';
import { CollectionStore, loadHistory } from '../dist/index.js';
import { tempDir, delay } from './helpers.js';

const KEYS = {
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
  tab: '\t',
  enter: '\r',
  esc: '\x1b',
  f1: '\x1bOP',
  f2: '\x1bOQ',
  f3: '\x1bOR',
  f4: '\x1bOS',
  f7: '\x1b[18~',
  f8: '\x1b[19~',
  f9: '\x1b[20~',
  end: '\x1b[F',
  home: '\x1b[H',
};

test('parseKeys understands F-keys, arrows, ctrl combos and pastes', () => {
  assert.deepEqual(parseKeys('\x1bOQ').map((k) => k.name), ['f2']);
  assert.deepEqual(parseKeys('\x1b[12~\x1b[21~').map((k) => k.name), ['f2', 'f10']);
  assert.deepEqual(parseKeys('\x1b[[D').map((k) => k.name), ['f4']);
  assert.deepEqual(parseKeys('\x1b[A\x1bOB').map((k) => k.name), ['up', 'down']);
  assert.deepEqual(parseKeys('\x1b[1;5A')[0], { name: 'up', input: '', ctrl: true });
  assert.deepEqual(parseKeys('\x13')[0], { name: 'text', input: 's', ctrl: true });
  assert.deepEqual(parseKeys('ab\r').map((k) => k.input || k.name), ['a', 'b', 'return']);
  assert.deepEqual(parseKeys('\x1b').map((k) => k.name), ['escape']);
  assert.deepEqual(parseKeys('\x7f\t\x1b[Z').map((k) => k.name), ['backspace', 'tab', 'shift-tab']);
  assert.equal(parseKeys('😀')[0].input, '😀');
});

test('editText edits single and multi-line values', () => {
  const t = (input) => ({ name: 'text', input, ctrl: false });
  const k = (name) => ({ name, input: '', ctrl: false });
  let s = { value: 'ac', cursor: 1 };
  s = editText(s, t('b'), false);
  assert.deepEqual(s, { value: 'abc', cursor: 2 });
  s = editText(s, k('backspace'), false);
  assert.deepEqual(s, { value: 'ac', cursor: 1 });
  assert.equal(editText(s, k('return'), false), null, 'Enter is not an edit in single-line fields');
  assert.equal(editText(s, k('up'), false), null);

  let m = { value: 'one\ntwo', cursor: 7 };
  m = editText(m, k('up'), true);
  assert.equal(m.cursor, 3);
  assert.equal(editText({ value: 'one', cursor: 1 }, k('up'), true), null, 'first line hands up to the caller');
  m = editText({ value: 'ab', cursor: 1 }, k('return'), true);
  assert.deepEqual(m, { value: 'a\nb', cursor: 2 });
  assert.deepEqual(editText({ value: 'foo bar', cursor: 7 }, { name: 'text', input: 'w', ctrl: true }, false), {
    value: 'foo ',
    cursor: 4,
  });
});

async function setup({ withCollection = true, fetchImpl, redact, extraRequests = [] } = {}) {
  const dir = await tempDir();
  if (withCollection) {
    const store = new CollectionStore(dir);
    const c = await store.create('Users API');
    await store.save({
      ...c,
      requests: [
        { id: 'r1', name: 'List users', method: 'GET', url: '{{base}}/users', headers: { authorization: 'Bearer s3cret' } },
        { id: 'r2', name: 'Create user', method: 'POST', url: '{{base}}/users', headers: {}, body: '{"name":"x"}' },
        ...extraRequests,
      ],
    });
    await fs.writeFile(path.join(dir, 'environment.json'), JSON.stringify({ base: 'http://api.test' }));
  }
  const calls = [];
  const fetch =
    fetchImpl ??
    (async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ users: [{ id: 1 }], token: 'resp-token' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
  const store = createAppStore({ dataDir: dir, fetch, redact });
  await store.getState().load();
  const ui = render(React.createElement(App, { store }));
  await delay(30);
  const press = async (...keys) => {
    for (const key of keys) {
      ui.stdin.write(KEYS[key] ?? key);
      await delay(15);
    }
  };
  return { dir, store, ui, press, calls };
}

// Wait for a condition instead of sleeping a fixed time, so slow machines
// (busy CPU, slow disk, antivirus) don't make the tests flaky.
const until = async (fn, ms = 5000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await delay(10);
  }
};

// The test runner turns colours on when run from a terminal (FORCE_COLOR), so
// compare against the screen with colour codes removed.
const plain = (ui) => ui.lastFrame().replace(/\x1b\[[0-9;]*m/g, '');

/** Waits until the screen matches (or, with `not`, stops matching) a pattern. */
async function screen(ui, pattern, { not = false, ms = 5000 } = {}) {
  try {
    await until(() => pattern.test(plain(ui)) !== not, ms);
  } catch {
    (not ? assert.doesNotMatch : assert.match)(plain(ui), pattern);
  }
}

const readJson = async (file) => {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
};

test('TUI shows collections, inspects a request with masked secrets, and sends it', async () => {
  const { ui, press, calls, store, dir } = await setup();
  try {
    await screen(ui, /Users API \(2\)/);
    await screen(ui, /List users/);
    await screen(ui, /History \(0\)/);
    await screen(ui, /Help/);

    await press('down');
    await screen(ui, /authorization: \[REDACTED\]/);
    assert.doesNotMatch(plain(ui), /s3cret/);

    await press('f9');
    await screen(ui, /authorization: Bearer s3cret/);
    await press('f9');

    await press('f2');
    await until(() => calls.length === 1 && !store.getState().sending);
    assert.equal(calls[0].url, 'http://api.test/users', '{{base}} is filled in');
    assert.equal(new Headers(calls[0].init.headers).get('authorization'), 'Bearer s3cret', 'the real secret is sent');
    await screen(ui, /200 OK/);
    await screen(ui, /"users"/);
    await screen(ui, /"token": "\[REDACTED\]"/);
    await screen(ui, /History \(1\)/);

    await press('f3');
    await screen(ui, /content-type: application\/json/);

    await until(async () => (await loadHistory(path.join(dir, 'history.json'))).length === 1);
    const history = await loadHistory(path.join(dir, 'history.json'));
    assert.equal(history[0].request.headers.authorization, '[REDACTED]', 'history on disk is redacted');
  } finally {
    ui.unmount();
  }
});

test('TUI creates a request with the editor and saves it to disk', async () => {
  const { ui, press, dir } = await setup({ withCollection: false });
  try {
    await screen(ui, /No collections yet/);
    await press('f7');
    await screen(ui, /New request/);
    await screen(ui, /› Collection +Default/);

    // Collection field: replace "Default" with "Demo".
    await press('\x15', 'Demo', 'tab');
    await press(' Tools / Net ', 'tab');
    await press('\x15', 'Ping', 'tab');
    await press('right', 'tab'); // GET -> POST
    await press('http://localhost/ping', 'tab');
    await press('bearer {{token}}', 'tab');
    await press('Accept: application/json', 'enter', 'X-Trace: 1', 'tab');
    await press('{"hello":"world"}');
    await press('f2');

    await screen(ui, /Saved "Ping" to Demo/);
    await screen(ui, /Demo \(1\)/);
    await screen(ui, /Ping/);

    const file = path.join(dir, 'collections', 'demo.json');
    await until(async () => (await readJson(file))?.requests?.length === 1);
    const saved = await readJson(file);
    assert.equal(saved.name, 'Demo');
    assert.equal(saved.requests[0].folder, 'Tools/Net');
    assert.equal(saved.requests[0].auth, 'bearer {{token}}');
    assert.equal(saved.requests[0].method, 'POST');
    assert.equal(saved.requests[0].url, 'http://localhost/ping');
    assert.deepEqual(saved.requests[0].headers, { Accept: 'application/json', 'X-Trace': '1' });
    assert.equal(saved.requests[0].body, '{"hello":"world"}');
  } finally {
    ui.unmount();
  }
});

test('TUI edits, cancels, and deletes with confirmation', async () => {
  const { ui, press, dir } = await setup();
  try {
    await press('down', 'f4');
    await screen(ui, /Edit request/);
    await press('esc');
    await screen(ui, /Edit request/, { not: true });

    await press('f4', 'tab', 'tab', 'tab', 'tab', 'tab', 'tab', 'enter', 'X-New: yes', 'f2');
    const file = path.join(dir, 'collections', 'users-api.json');
    await until(async () => 'X-New' in ((await readJson(file))?.requests?.[0]?.headers ?? {}));
    let saved = await readJson(file);
    assert.deepEqual(saved.requests[0].headers, { authorization: 'Bearer s3cret', 'X-New': 'yes' });
    await screen(ui, /Saved/); // the file is written just before the editor closes

    await press('f8');
    await screen(ui, /Delete request "List users"\? \[y\/N\]/);
    await press('n');
    await press('f8', 'y');
    await until(async () => (await readJson(file))?.requests?.length === 1);
    saved = await readJson(file);
    assert.deepEqual(saved.requests.map((r) => r.name), ['Create user']);
    await screen(ui, /Users API \(1\)/);
  } finally {
    ui.unmount();
  }
});

test('TUI navigation: collapse, focus switch, help, and network errors', async () => {
  const fetchImpl = async () => {
    throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED') });
  };
  const { ui, press, store } = await setup({ fetchImpl });
  try {
    await press('enter'); // collapse "Users API"
    await screen(ui, /List users/, { not: true });
    await press('right');
    await screen(ui, /List users/);

    await press('f1');
    await screen(ui, /Switch between Collections and Inspector/);
    await press('x');
    await screen(ui, /Switch between Collections and Inspector/, { not: true });

    await press('down', 'tab');
    assert.equal(store.getState().focus, 'right');
    await press('tab');

    await press('2'); // digit alias for F2
    await until(() => !store.getState().sending && store.getState().history.length === 1);
    await screen(ui, /ECONNREFUSED/);

    // History entries with masked secrets cannot be replayed blindly.
    await press('end');
    await press('f2');
    await screen(ui, /masked secrets/);
  } finally {
    ui.unmount();
  }
});

test('TUI history on disk stays redacted even while secrets are shown', async () => {
  const { ui, press, store, dir } = await setup({ redact: false });
  try {
    await press('down');
    await screen(ui, /authorization: Bearer s3cret/);
    await press('f2');
    await until(() => !store.getState().sending && store.getState().history.length === 1);
    const history = await readJson(path.join(dir, 'history.json'));
    assert.equal(history[0].request.headers.authorization, '[REDACTED]');
    assert.doesNotMatch(JSON.stringify(history), /s3cret|resp-token/);
    if (process.platform !== 'win32') {
      assert.equal((await fs.stat(path.join(dir, 'history.json'))).mode & 0o777, 0o600);
      assert.equal((await fs.stat(dir)).mode & 0o777, 0o700);
    }
  } finally {
    ui.unmount();
  }
});

test('TUI asks before sending environment variables, and Enter means No', async () => {
  process.env.API_DEBUGGER_TEST_SECRET = 'env-s3cret';
  const { ui, press, store, calls } = await setup({
    extraRequests: [
      { id: 'r3', name: 'Uses env', method: 'GET', url: 'http://elsewhere.test/x', headers: { 'x-key': '{{$env.API_DEBUGGER_TEST_SECRET}}' } },
    ],
  });
  try {
    await press('down', 'down', 'down'); // "Uses env"
    await screen(ui, /elsewhere\.test/);
    await press('f2');
    await screen(ui, /Send environment variable API_DEBUGGER_TEST_SECRET to http:\/\/elsewhere\.test\?/);
    await press('enter');
    await screen(ui, /Send environment variable/, { not: true });
    assert.equal(calls.length, 0, 'Enter declines');

    await press('f2');
    await screen(ui, /Send environment variable/);
    await press('y');
    await until(() => calls.length === 1 && !store.getState().sending);
    assert.equal(new Headers(calls[0].init.headers).get('x-key'), 'env-s3cret');

    await press('f2'); // approved for this session: no second question
    await until(() => calls.length === 2 && !store.getState().sending);
  } finally {
    delete process.env.API_DEBUGGER_TEST_SECRET;
    ui.unmount();
  }
});

test('TUI never shows a secret on screen while masking is on', async () => {
  process.env.API_DEBUGGER_FRAME_SECRET = 'env-secret-777';
  let release;
  const held = new Promise((r) => (release = r));
  const fetchImpl = async (url, init) => {
    await held; // keep "Sending…" on screen
    const sent = Object.fromEntries(new Headers(init.headers));
    if (String(url).includes('/fail')) throw new TypeError(`fetch failed for ${url}`);
    return new Response(JSON.stringify({ echo: sent, url: String(url), note: 'Your key is env-secret-777' }), {
      headers: { 'content-type': 'application/json', 'x-echo': sent['x-tenant-ref'] ?? '' },
    });
  };
  const { ui, press, store } = await setup({
    fetchImpl,
    extraRequests: [
      {
        id: 'r3',
        name: 'Secrets everywhere',
        method: 'POST',
        url: 'http://api.test/x?api_key={{$env.API_DEBUGGER_FRAME_SECRET}}',
        headers: { 'X-Tenant-Ref': '{{$env.API_DEBUGGER_FRAME_SECRET}}', Authorization: 'Bearer lit-secret-888' },
        body: '{"password":"lit-secret-999","ref":"{{$env.API_DEBUGGER_FRAME_SECRET}}"}',
      },
      { id: 'r4', name: 'Failing', method: 'GET', url: 'http://api.test/fail?api_key={{$env.API_DEBUGGER_FRAME_SECRET}}', headers: {} },
    ],
  });
  try {
    await press('down', 'down', 'down'); // "Secrets everywhere"
    await screen(ui, /Secrets everywhere/);
    await press('f2', 'y');
    await screen(ui, /Sending POST/);
    release();
    await until(() => !store.getState().sending && store.getState().history.length === 1);
    for (const view of ['f3', 'f3', 'f3']) await press(view); // every Inspector tab
    await press('end', 'f3', 'f3', 'f3'); // the history entry, every tab
    await press('f4'); // the editor, opened from history
    await screen(ui, /Edit request|New request/);
    await press('esc');
    await screen(ui, /Edit request|New request/, { not: true });
    await press('home', 'down', 'down', 'down', 'down', 'f2', 'y'); // "Failing"
    await until(() => !store.getState().sending && store.getState().history.length === 2);
    await screen(ui, /fetch failed/);

    const seen = ui.frames.map((f) => f.replace(/\x1b\[[0-9;]*m/g, '')).join('\n');
    for (const secret of ['env-secret-777', 'lit-secret-888', 'lit-secret-999']) {
      assert.doesNotMatch(seen, new RegExp(secret), `${secret} appeared on screen`);
    }
    assert.match(seen, /Sending POST/, 'the sending state was captured');
  } finally {
    delete process.env.API_DEBUGGER_FRAME_SECRET;
    ui.unmount();
  }
});
