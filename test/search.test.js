import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { render } from 'ink-testing-library';
import { App } from '../dist/tui/App.js';
import { createAppStore } from '../dist/store/useAppStore.js';
import { findInLines, matchesWords, MAX_MATCHES, wrapIndex } from '../dist/tui/search.js';
import { tempDir, delay } from './helpers.js';

const request = (id, name, method, url) => ({ id, name, method, url, headers: {} });
const log = (method, url, status, body) => ({
  request: { method, url, headers: {} },
  response: { status, statusText: '', headers: {}, body },
  duration: 1,
  timestamp: '2026-01-01T00:00:00.000Z',
});
const collections = [
  { id: 'u', name: 'Users', requests: [request('1', 'List', 'GET', 'http://a/users'), request('2', 'Create', 'POST', 'http://a/users')] },
  { id: 'o', name: 'Orders', requests: [request('3', 'List', 'GET', 'http://a/orders?token=hunter2')] },
];

async function open(state = {}, options = {}) {
  const store = createAppStore({ dataDir: await tempDir(), ...options });
  await store.getState().load();
  store.setState({ collections, ...state });
  const ui = render(React.createElement(App, { store }));
  await delay(30);
  const screen = () => ui.lastFrame().replace(/\x1b\[[0-9;]*m/g, '');
  const wait = async (check) => {
    for (let i = 0; i < 500 && !check(); i++) await delay(10);
    assert.ok(check(), `${check}\n${screen()}`);
  };
  const type = async (...keys) => {
    for (const key of keys) {
      ui.stdin.write(key);
      await delay(15);
    }
  };
  return { store, ui, screen, wait, type };
}
const names = (store) => store.getState().tree().map((t) => t.request?.id ?? t.collection?.id ?? t.entry?.response.status ?? 'history');

test('search helpers', () => {
  assert.ok(matchesWords('POST Create users', 'users post'));
  assert.ok(!matchesWords('POST Create users', 'users get'));
  assert.deepEqual(findInLines([{ text: 'a.b A.B axb' }, { text: 'İa.b' }], 'a.b'), [
    { line: 0, start: 0, length: 3 }, { line: 0, start: 4, length: 3 }, { line: 1, start: 1, length: 3 },
  ]);
  assert.equal(findInLines([{ text: 'a'.repeat(MAX_MATCHES * 3) }], 'a').length, MAX_MATCHES);
  assert.deepEqual([wrapIndex(-1, 3), wrapIndex(3, 3), wrapIndex(5, 0)], [2, 0, 0]);
});

test('TUI: / filters the tree, Enter keeps the filter, Esc clears it', async () => {
  const history = [log('GET', 'http://a/orders', 500), log('POST', 'http://a/users', 201)];
  const { store, ui, screen, wait, type } = await open({ history, expanded: { u: false } });
  try {
    await type('/', 'p', 'o', 's', 't');
    await wait(() => /Filter requests: post/.test(screen()));
    assert.deepEqual(names(store), ['u', '2', 'history', 201], 'collapsed folders are searched too');
    assert.equal(store.getState().selected().request.id, '2', 'the first match is selected');
    assert.match(screen(), /Users \(1\/2\)/);
    await type('\r');
    assert.equal(store.getState().mode, 'browse');
    await wait(() => /Collections \/post/.test(screen()));

    await type('\x1b[B', '\x1b[B');
    const picked = store.getState().selected();
    assert.equal(picked.index, 1, 'keeps the index in the whole history');
    await type('8');
    await wait(() => store.getState().history.length === 1);
    assert.equal(store.getState().history[0].response.status, 500, 'deletes the entry that was selected');

    await type('\x1b');
    await wait(() => store.getState().filter === ''); // a lone Esc arrives a little later
    assert.deepEqual(names(store), ['u', 'o', '3', 'history', 500]);

    await type('/', 'zzz');
    await wait(() => /No matches/.test(screen()));
    await type('2', '\x15', 'orders 500', '\r');
    assert.deepEqual(names(store), ['history', 500]);
  } finally {
    ui.unmount();
  }
});

test('TUI: masked values cannot be found while masking is on', async () => {
  const { store, ui, type } = await open();
  try {
    await type('/', 'hunter2');
    assert.deepEqual(names(store), []);
    await type('\r');
    store.getState().toggleRedact();
    assert.deepEqual(names(store), ['o', '3']);
  } finally {
    ui.unmount();
  }
});

test('TUI: saving a request the filter hides shows it; a new history entry keeps the selection', async () => {
  const { store, ui, type } = await open({ history: [log('GET', 'http://a/x', 200)] }, { fetch: async () => new Response('ok') });
  try {
    await type('/', 'orders', '\r', '7');
    const values = { collection: 'Other', name: 'New', method: 'GET', url: 'http://b', headers: '', body: '' };
    assert.ok(await store.getState().saveEditor(values));
    assert.equal(store.getState().filter, '');
    assert.equal(store.getState().selected().request.name, 'New');

    store.getState().setSearch('List');
    assert.equal(store.getState().selected().request.id, '1');
    await store.getState().send();
    assert.equal(store.getState().selected().request.id, '1');
  } finally {
    ui.unmount();
  }
});

test('TUI: find in a response jumps to matches, also far down and far right', async () => {
  const body = Array.from({ length: 500 }, (_, i) => (i === 400 ? `${'x'.repeat(300)}Needle` : i === 450 ? 'needle two' : `row ${i}`)).join('\n');
  const { store, ui, screen, wait, type } = await open({ cursor: 1, focus: 'right', view: 'response', results: { 'u/1': log('GET', 'http://a', 200, body) } });
  try {
    await type('/', 'needle');
    await wait(() => /match 1\/2/.test(screen()) && /xNeedle/.test(screen()));
    await type('\r', 'n');
    await wait(() => /match 2\/2/.test(screen()) && /needle two/.test(screen()));
    await type('n');
    await wait(() => /match 1\/2/.test(screen()) && /xNeedle/.test(screen()));
    await type('N');
    await wait(() => /match 2\/2/.test(screen()));

    const { scroll } = store.getState();
    await type('k', 'k');
    assert.equal(store.getState().scroll, scroll - 2, 'you can scroll away from a match');

    await type('\x1b');
    await wait(() => store.getState().find === ''); // a lone Esc arrives a little later
    assert.equal(store.getState().focus, 'right');
    await type('n');
    assert.equal(store.getState().mode, 'edit', 'n is New again');
  } finally {
    ui.unmount();
  }
});
