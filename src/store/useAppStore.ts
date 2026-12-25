import path from 'node:path';
import { createHash } from 'node:crypto';
import { createContext, useContext } from 'react';
import { createStore, StoreApi, useStore } from 'zustand';
import { Collection, LogData, SavedRequest } from '../core/types.js';
import { CollectionStore, DEFAULT_DATA_DIR, newRequestId } from '../core/collections.js';
import { executeRequest } from '../core/fetcher.js';
import { exportToJson, loadHistory, saveHistory } from '../core/history.js';
import {
  containsPlaceholder,
  containsRedacted,
  isSensitiveField,
  isSensitiveHeader,
  redactLog,
  redactSecretsInText,
  redactUrl,
  redactValues,
} from '../core/redactor.js';
import { envNames, loadEnvironment, resolveRequest, Variables } from '../core/environment.js';
import { parseHeaderLines } from '../core/headers.js';
import { limitBody } from '../core/body.js';
import { restrictPermissions } from '../core/files.js';
import { parseCurl, toCurl } from '../core/curl.js';
import { copyToClipboard, CopyResult } from '../tui/clipboard.js';
import { matchesWords } from '../tui/search.js';

export type FocusPane = 'left' | 'right';
export type InspectorView = 'request' | 'response' | 'headers';
export type Mode = 'browse' | 'edit' | 'import' | 'search' | 'confirm' | 'help';

export const HISTORY_ID = '__history__';
export const MAX_HISTORY = 200;
/** Bodies larger than this are replaced by a placeholder in history.json. */
export const MAX_HISTORY_BODY_BYTES = 256 * 1024;

/** Names of the `{{$env.NAME}}` placeholders in a request. */
export function envPlaceholders(request: SavedRequest): string[] {
  return envNames([request.url, ...Object.entries(request.headers).flat(), request.body ?? ''].join('\n'));
}

/**
 * Where a request stores a secret as plain text instead of a placeholder:
 * sensitive headers, query parameters or JSON fields with a literal value,
 * and values that look like well-known secrets. Used to warn when saving.
 */
export function literalSecrets(request: SavedRequest): string[] {
  const found: string[] = [];
  const literal = (v: unknown) => !(typeof v === 'string' && /\{\{[^}]+\}\}/.test(v)) && v !== '' && v !== undefined;
  for (const [name, value] of Object.entries(request.headers)) {
    if ((isSensitiveHeader(name) && literal(value)) || redactSecretsInText(value) !== value) found.push(name);
  }
  const strip = (t: string) => t.replace(/\{\{[^}]+\}\}/g, '');
  if (redactUrl(strip(request.url)) !== strip(request.url)) {
    try {
      const params = new URL(request.url.replace(/^\{\{[^}]+\}\}/, 'http://x')).searchParams;
      for (const [k, v] of params) if (isSensitiveField(k) && literal(v)) found.push(`?${k}`);
    } catch {
      /* not a URL yet */
    }
    if (!found.some((f) => f.startsWith('?')) && redactSecretsInText(strip(request.url)) !== strip(request.url)) found.push('URL');
  }
  if (request.body) {
    const walk = (v: unknown, depth: number) => {
      if (!v || typeof v !== 'object' || depth > 50) return;
      for (const [k, inner] of Object.entries(v)) {
        if (isSensitiveField(k) && literal(inner) && (typeof inner !== 'object' || inner === null)) found.push(k);
        else walk(inner, depth + 1);
      }
    };
    try {
      walk(JSON.parse(request.body), 0);
    } catch {
      /* not JSON */
    }
    if (redactSecretsInText(strip(request.body)) !== strip(request.body) && !found.includes('body')) found.push('body');
  }
  return [...new Set(found)];
}

export type TreeItem =
  /** `shown`: how many of its requests match the filter, while there is one. */
  | { type: 'collection'; collection: Collection; expanded: boolean; shown?: number }
  | { type: 'request'; collection: Collection; request: SavedRequest }
  | { type: 'history-header'; count: number; expanded: boolean; shown?: number }
  | { type: 'history'; index: number; entry: LogData };

export interface EditorValues {
  collection: string;
  name: string;
  method: string;
  url: string;
  headers: string;
  body: string;
}

export interface EditorState {
  initial: EditorValues;
  /** Request being edited; null creates a new one. */
  target: { collectionId: string; requestId: string } | null;
}

export interface StatusMessage {
  text: string;
  tone: 'info' | 'success' | 'warning' | 'error';
}

export interface AppState {
  dataDir: string;
  collections: Collection[];
  history: LogData[];
  vars: Variables;
  /** Last exchange per saved request, keyed by `collectionId/requestId`. */
  results: Record<string, LogData>;
  expanded: Record<string, boolean>;
  cursor: number;
  focus: FocusPane;
  view: InspectorView;
  scroll: number;
  mode: Mode;
  /** Only tree items that match this are shown ('' shows all). */
  filter: string;
  /** Text to find in the Inspector, and which match is current (wraps around). */
  find: string;
  findIndex: number;
  editor: EditorState | null;
  confirm: { message: string; onYes: () => Promise<void> } | null;
  status: StatusMessage | null;
  sending: boolean;
  redact: boolean;
  /** Values of the environment variables sent this session: masked wherever they show up. */
  secretValues: string[];

  load: () => Promise<void>;
  tree: () => TreeItem[];
  selected: () => TreeItem | undefined;
  moveCursor: (delta: number) => void;
  setCursor: (index: number) => void;
  activate: () => void;
  collapse: () => void;
  /** Starts typing a search for the focused pane. */
  openSearch: () => void;
  /** Applies what was typed so far. */
  setSearch: (text: string) => void;
  /** Stops typing; the search stays active. */
  acceptSearch: () => void;
  /** Removes the focused pane's search. */
  clearSearch: () => void;
  findNext: (step: 1 | -1) => void;
  setFocus: (pane: FocusPane) => void;
  toggleFocus: () => void;
  cycleView: () => void;
  setView: (view: InspectorView) => void;
  scrollBy: (delta: number) => void;
  toggleRedact: () => void;
  toggleHelp: () => void;
  setStatus: (text: string, tone?: StatusMessage['tone']) => void;
  send: () => Promise<void>;
  /** Aborts the request in progress, if any. */
  cancelSend: () => void;
  openEditor: () => void;
  newRequest: () => void;
  cancelEditor: () => void;
  /** Copies the selected request as a curl command. */
  copyCurl: () => Promise<void>;
  openImport: () => void;
  /** Opens a pasted curl command in the editor. */
  importCurl: (command: string) => void;
  saveEditor: (values: EditorValues) => Promise<boolean>;
  askDelete: () => void;
  answerConfirm: (yes: boolean) => Promise<void>;
}

export interface StoreOptions {
  dataDir?: string;
  redact?: boolean;
  fetch?: typeof fetch;
  timeout?: number;
  /** Puts text on the clipboard (replaced in tests). */
  copy?: (text: string) => Promise<CopyResult>;
}

export const resultKey = (collectionId: string, requestId: string) => `${collectionId}/${requestId}`;

// What a tree item can be found by. Kept per object (they are never changed
// in place), because masking every URL again on each key press is slow.
const searchTexts = [new WeakMap<object, string>(), new WeakMap<object, string>()];

function searchText(source: SavedRequest | LogData, redact: boolean): string {
  const cache = searchTexts[redact ? 1 : 0];
  let text = cache.get(source);
  if (text === undefined) {
    const { method, url } = 'request' in source ? source.request : source;
    const label = 'request' in source ? (source.error ? 'ERR' : String(source.response.status)) : source.name;
    // Masked like on screen: a search must not reveal what a hidden value is.
    text = redact ? `${label} ${method} ${redactUrl(url)}` : `${label} ${method} ${url}`;
    cache.set(source, text);
  }
  return text;
}

/** The tree with only what matches the filter; folders are open and empty ones left out. */
function buildFilteredTree(state: Pick<AppState, 'collections' | 'history' | 'filter' | 'redact'>): TreeItem[] {
  const items: TreeItem[] = [];
  const matches = (source: SavedRequest | LogData, folder = '') =>
    matchesWords(`${folder} ${searchText(source, state.redact)}`, state.filter);
  for (const collection of state.collections) {
    const requests = collection.requests.filter((r) => matches(r, collection.name));
    if (!requests.length && !matchesWords(collection.name, state.filter)) continue;
    items.push({ type: 'collection', collection, expanded: true, shown: requests.length });
    for (const request of requests) items.push({ type: 'request', collection, request });
  }
  // The index stays the one in the whole history.
  const entries = state.history.map((entry, index) => ({ type: 'history' as const, index, entry })).filter((h) => matches(h.entry));
  if (entries.length) {
    items.push({ type: 'history-header', count: state.history.length, expanded: true, shown: entries.length }, ...entries);
  }
  return items;
}

function buildTree(state: Pick<AppState, 'collections' | 'history' | 'expanded' | 'filter' | 'redact'>): TreeItem[] {
  if (state.filter) return buildFilteredTree(state);
  const items: TreeItem[] = [];
  for (const collection of state.collections) {
    const expanded = state.expanded[collection.id] ?? true;
    items.push({ type: 'collection', collection, expanded });
    if (expanded) {
      for (const request of collection.requests) items.push({ type: 'request', collection, request });
    }
  }
  const historyExpanded = state.expanded[HISTORY_ID] ?? true;
  items.push({ type: 'history-header', count: state.history.length, expanded: historyExpanded });
  if (historyExpanded) {
    state.history.forEach((entry, index) => items.push({ type: 'history', index, entry }));
  }
  return items;
}

/** "GET /users", for a request that has no name yet. */
function nameFor(method: string, url: string): string {
  try {
    return `${method} ${new URL(url).pathname}`;
  } catch {
    return `${method} ${url}`;
  }
}

function editorValuesFrom(
  collection: string,
  request?: Partial<Omit<SavedRequest, 'body'>> & { body?: unknown }
): EditorValues {
  const body =
    request?.body === undefined
      ? ''
      : typeof request.body === 'string'
        ? request.body
        : JSON.stringify(request.body, null, 2);
  return {
    collection,
    name: request?.name ?? '',
    method: request?.method ?? 'GET',
    url: request?.url ?? '',
    headers: Object.entries(request?.headers ?? {})
      .map(([k, v]) => `${k}: ${v}`)
      .join('\n'),
    body,
  };
}

export function createAppStore(options: StoreOptions = {}): StoreApi<AppState> {
  const dataDir = options.dataDir ?? DEFAULT_DATA_DIR;
  const collectionsStore = new CollectionStore(dataDir);
  const historyFile = path.join(dataDir, 'history.json');

  return createStore<AppState>()((set, get) => {
    const fail = (err: unknown) => get().setStatus((err as Error).message ?? String(err), 'error');

    const persistCollection = async (collection: Collection) => {
      await collectionsStore.save(collection);
      set((s) => ({
        collections: s.collections.some((c) => c.id === collection.id)
          ? s.collections.map((c) => (c.id === collection.id ? collection : c))
          : [...s.collections, collection],
      }));
    };

    // History is always stored redacted, whatever the screen shows (F9 /
    // --no-redact only change the display), and without huge bodies.
    const recordHistory = async (log: LogData): Promise<Error | undefined> => {
      const redacted = redactValues(redactLog(log), get().secretValues);
      const entry: LogData = {
        ...redacted,
        request: { ...redacted.request, body: limitBody(redacted.request.body, MAX_HISTORY_BODY_BYTES) },
        response: { ...redacted.response, body: limitBody(redacted.response.body, MAX_HISTORY_BODY_BYTES) },
      };
      // Keep the selection on the same history entry: the new one shifts them all down.
      const before = get().selected();
      set((s) => ({ history: [entry, ...s.history].slice(0, MAX_HISTORY) }));
      if (before?.type === 'history') {
        const index = get().tree().findIndex((t) => t.type === 'history' && t.entry === before.entry);
        set({ cursor: index >= 0 ? index : Math.min(get().cursor, get().tree().length - 1) });
      }
      try {
        await exportToJson(entry, historyFile, MAX_HISTORY);
      } catch (err) {
        return err as Error;
      }
    };

    // Requests the user allowed to send environment variables, this session only.
    const approvedEnv = new Set<string>();
    let inFlight: AbortController | undefined;

    const focusItem = (predicate: (item: TreeItem) => boolean) => {
      let index = get().tree().findIndex(predicate);
      if (index < 0 && get().filter) {
        // Hidden by the filter (e.g. a request just saved): show everything again.
        set({ filter: '' });
        index = get().tree().findIndex(predicate);
      }
      if (index >= 0) set({ cursor: index, scroll: 0 });
    };

    /** Changes the filter and keeps the same item selected, or else picks the first match. */
    const setFilter = (filter: string) => {
      const before = get().selected();
      set({ filter });
      const items = get().tree();
      const same = (t: TreeItem) =>
        t.type === before?.type &&
        (t.type === 'request' ? t.request === (before as typeof t).request
          : t.type === 'history' ? t.entry === (before as typeof t).entry
          : t.type === 'collection' ? t.collection === (before as typeof t).collection
          : true);
      const isRequest = (t: TreeItem) => t.type === 'request' || t.type === 'history';
      let index = items.findIndex(same);
      if (filter && (index < 0 || !isRequest(items[index]))) index = items.findIndex(isRequest);
      const kept = index >= 0 && same(items[index]);
      set((s) => ({ cursor: Math.max(0, index), scroll: kept ? s.scroll : 0 }));
    };

    return {
      dataDir,
      collections: [],
      history: [],
      vars: {},
      results: {},
      expanded: {},
      cursor: 0,
      focus: 'left',
      view: 'request',
      scroll: 0,
      mode: 'browse',
      filter: '',
      find: '',
      findIndex: 0,
      editor: null,
      confirm: null,
      status: null,
      sending: false,
      redact: options.redact ?? true,
      secretValues: [],

      load: async () => {
        // Older versions created these with default (often world-readable) permissions.
        await restrictPermissions([
          { path: dataDir, dir: true },
          { path: collectionsStore.dir, dir: true },
          { path: historyFile },
        ]);
        const [collections, stored, vars] = await Promise.all([
          collectionsStore.list(),
          loadHistory(historyFile),
          loadEnvironment(dataDir),
        ]);
        set({ collections, history: [...stored].reverse(), vars, cursor: 0 });
        const { unreadable } = collectionsStore;
        if (unreadable.length) {
          get().setStatus(`Not valid collection files, left unchanged: ${unreadable.join(', ')}`, 'warning');
        }
      },

      tree: () => buildTree(get()),
      selected: () => get().tree()[get().cursor],

      moveCursor: (delta) => {
        const length = get().tree().length;
        const cursor = Math.max(0, Math.min(length - 1, get().cursor + delta));
        if (cursor !== get().cursor) set({ cursor, scroll: 0 });
      },
      setCursor: (index) => {
        const length = get().tree().length;
        set({ cursor: Math.max(0, Math.min(length - 1, index)), scroll: 0 });
      },

      activate: () => {
        const item = get().selected();
        if (!item) return;
        if (item.type === 'collection' || item.type === 'history-header') {
          if (get().filter) return; // folders stay open while filtering
          const id = item.type === 'collection' ? item.collection.id : HISTORY_ID;
          set((s) => ({ expanded: { ...s.expanded, [id]: !item.expanded } }));
        } else {
          set({ focus: 'right' });
        }
      },

      collapse: () => {
        const { tree, cursor } = get();
        const items = tree();
        const item = items[cursor];
        if (!item) return;
        if ((item.type === 'collection' || item.type === 'history-header') && item.expanded && !get().filter) {
          get().activate();
          return;
        }
        // Jump to the parent header.
        for (let i = cursor - 1; i >= 0; i--) {
          const t = items[i].type;
          if ((item.type === 'request' && t === 'collection') || (item.type === 'history' && t === 'history-header')) {
            set({ cursor: i, scroll: 0 });
            return;
          }
        }
      },

      openSearch: () => set({ mode: 'search' }),
      setSearch: (text) => {
        if (get().focus === 'left') setFilter(text.trimStart());
        else set({ find: text, findIndex: 0 });
      },
      acceptSearch: () => {
        set({ mode: 'browse' });
        if (get().focus === 'left') setFilter(get().filter.trim());
      },
      clearSearch: () => {
        set({ mode: 'browse' });
        if (get().focus === 'left') setFilter('');
        else set({ find: '', findIndex: 0 });
      },
      findNext: (step) => set((s) => ({ findIndex: s.findIndex + step })),

      setFocus: (pane) => set({ focus: pane }),
      toggleFocus: () => set((s) => ({ focus: s.focus === 'left' ? 'right' : 'left' })),
      cycleView: () =>
        set((s) => ({
          view: s.view === 'request' ? 'response' : s.view === 'response' ? 'headers' : 'request',
          scroll: 0,
        })),
      setView: (view) => set({ view, scroll: 0 }),
      scrollBy: (delta) => set((s) => ({ scroll: Math.max(0, s.scroll + delta) })),
      toggleRedact: () => {
        const redact = !get().redact;
        set({ redact });
        get().setStatus(redact ? 'Secrets are masked' : 'Secrets are visible', 'info');
      },
      toggleHelp: () => set((s) => ({ mode: s.mode === 'help' ? 'browse' : 'help' })),
      setStatus: (text, tone = 'info') => set({ status: { text, tone } }),

      send: async () => {
        const item = get().selected();
        if (!item || get().sending) return;

        let method: string;
        let url: string;
        let headers: Record<string, string>;
        let body: string | undefined;
        let key: string | undefined;
        let usesEnv = false;

        if (item.type === 'request') {
          const resolved = resolveRequest(item.request, get().vars);
          ({ method, url, headers, body } = resolved);
          key = resultKey(item.collection.id, item.request.id);
          if (containsRedacted(url) || containsRedacted(headers) || containsRedacted(body)) {
            get().setStatus('This request still contains [REDACTED]. Press F4 and fill in the real value or a {{variable}}.', 'error');
            return;
          }

          // A collection from someone else (e.g. a cloned repository) could use
          // {{$env.NAME}} to send your environment's secrets to any host: ask first.
          const names = envPlaceholders(item.request);
          if (names.length) {
            // Approval is per origin (scheme + host + port): approving
            // https://api.example.com doesn't approve plain http.
            let host = url;
            try {
              host = new URL(/^[a-z][a-z\d+\-.]*:\/\//i.test(url) ? url : `http://${url}`).origin;
            } catch {
              /* show the raw url */
            }
            // Tied to the values too (as a hash, so they aren't kept around in
            // another form): if one changes, you're asked again.
            const valueHash = createHash('sha256').update(JSON.stringify(names.map((n) => process.env[n] ?? null))).digest('hex');
            const approval = `${key}\n${host}\n${names.join(',')}\n${valueHash}`;
            if (!approvedEnv.has(approval)) {
              set({
                mode: 'confirm',
                confirm: {
                  message: `Send environment variable${names.length > 1 ? 's' : ''} ${names.join(', ')} to ${host}?`,
                  onYes: async () => {
                    approvedEnv.add(approval);
                    await get().send();
                  },
                },
              });
              return;
            }
            usesEnv = true;
            const values = names.map((n) => process.env[n]).filter((v): v is string => !!v);
            set((s) => ({ secretValues: [...new Set([...s.secretValues, ...values])] }));
          }
        } else if (item.type === 'history') {
          const req = item.entry.request;
          // Everything that is sent is checked: URL, header names and values, body.
          if (containsRedacted(req.url) || containsRedacted(req.headers) || containsRedacted(req.body)) {
            get().setStatus('This entry has masked secrets. Save it to a collection (F4) and fill them in first.', 'error');
            return;
          }
          if (containsPlaceholder(req.url) || containsPlaceholder(req.headers) || containsPlaceholder(req.body)) {
            get().setStatus('This entry was trimmed in history (e.g. a large body). Save it to a collection (F4) and fill it in first.', 'error');
            return;
          }
          method = req.method;
          url = req.url;
          headers = { ...req.headers };
          body = req.body === undefined ? undefined : typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
        } else {
          get().setStatus('Select a request to send', 'info');
          return;
        }

        if (!url.trim()) {
          get().setStatus('This request has no URL. Press F4 to edit it.', 'error');
          return;
        }
        if (!/^[a-z][a-z\d+\-.]*:\/\//i.test(url)) url = `http://${url}`;
        const sendBody = method === 'GET' || method === 'HEAD' ? undefined : body || undefined;

        // The URL is fully resolved here ({{$env.*}} filled in): mask it like the Inspector does.
        const shownUrl = get().redact ? redactValues(redactUrl(url), get().secretValues) : url;
        set({ sending: true, status: { text: `Sending ${method} ${shownUrl}…`, tone: 'info' } });
        inFlight = new AbortController();
        const { data, error } = await executeRequest(url, {
          signal: inFlight.signal,
          method,
          headers,
          body: sendBody,
          fetch: options.fetch,
          timeout: options.timeout ?? 30000,
          // Environment variables go only to the origin you approved, not wherever it redirects.
          crossOriginRedirects: usesEnv ? 'stop' : 'follow',
        });
        set((s) => ({
          results: key ? { ...s.results, [key]: data } : s.results,
          view: 'response',
          scroll: 0,
        }));
        try {
          const current = get().selected();
          const stillThere = item.type === 'history' && current?.type === 'history' && current.entry === item.entry;
          const historyError = await recordHistory(data);
          if (stillThere) focusItem((t) => t.type === 'history' && t.index === 0);
          const location = data.response.headers.location;
          let stoppedAt: string | undefined;
          if (usesEnv && location && data.response.status >= 300 && data.response.status < 400) {
            try {
              const next = new URL(location, url);
              if (next.origin !== new URL(url).origin) stoppedAt = next.host;
            } catch {
              /* not a usable redirect */
            }
          }
          if (error) {
            // Masked on screen like everything else, unless secrets are shown (F9).
            const shown = get().redact ? redactValues(redactLog(data).error ?? error.message, get().secretValues) : error.message;
            get().setStatus(shown, 'error');
          } else if (stoppedAt) {
            get().setStatus(`${data.response.status}: not following the redirect to ${stoppedAt}, because this request sends environment variables`, 'warning');
          } else if (historyError) {
            get().setStatus(`${data.response.status}, but history was not saved: ${historyError.message}`, 'warning');
          } else get().setStatus(`${data.response.status} ${data.response.statusText} in ${data.duration}ms`, data.response.status >= 400 ? 'error' : 'success');
        } finally {
          // Only finish once history is saved and the status is set, so a key
          // pressed meanwhile can't be overwritten by this request's result.
          inFlight = undefined;
          set({ sending: false });
        }
      },

      cancelSend: () => inFlight?.abort(new Error('Request cancelled')),

      openEditor: () => {
        const item = get().selected();
        if (!item) return;
        if (item.type === 'request') {
          set({
            mode: 'edit',
            editor: {
              initial: editorValuesFrom(item.collection.name, item.request),
              target: { collectionId: item.collection.id, requestId: item.request.id },
            },
          });
        } else if (item.type === 'history') {
          const { request } = item.entry;
          set({
            mode: 'edit',
            editor: {
              initial: editorValuesFrom(get().collections[0]?.name ?? 'Default', { ...request, name: nameFor(request.method, request.url) }),
              target: null,
            },
          });
        } else {
          get().newRequest();
        }
      },

      newRequest: () => {
        const item = get().selected();
        const collectionName =
          item?.type === 'collection' || item?.type === 'request'
            ? item.collection.name
            : (get().collections[0]?.name ?? 'Default');
        set({
          mode: 'edit',
          editor: { initial: editorValuesFrom(collectionName, { name: 'New request', method: 'GET' }), target: null },
        });
      },

      cancelEditor: () => set({ mode: 'browse', editor: null }),

      copyCurl: async () => {
        const item = get().selected();
        if (item?.type !== 'request' && item?.type !== 'history') {
          get().setStatus('Select a request to copy', 'info');
          return;
        }
        const saved = item.type === 'request';
        const source = saved ? item.request : item.entry.request;
        const method = source.method.toUpperCase();
        const body = source.body === undefined || typeof source.body === 'string' ? source.body : JSON.stringify(source.body);
        try {
          const command = toCurl(
            // The same request F2 sends: no body with GET and HEAD.
            { method, url: source.url, headers: source.headers, body: method === 'GET' || method === 'HEAD' ? undefined : (body as string | undefined) },
            // History holds text as it was sent, so a placeholder left in it wasn't a variable.
            { vars: saved ? get().vars : {}, env: saved, redact: get().redact }
          );
          const result = await (options.copy ?? copyToClipboard)(command);
          const done = result === 'copied' ? 'Copied as cURL' : 'Sent as cURL to the terminal clipboard (not every terminal supports this)';
          if (containsPlaceholder(source.body)) get().setStatus(`${done}, but this entry was trimmed in history: its body is incomplete`, 'warning');
          else if (/\[REDACTED\]|%5BREDACTED%5D/.test(command)) {
            get().setStatus(`${done}, secrets masked.${saved ? ' Press F9 to show them, then copy again to include them.' : ''}`, 'warning');
          } else get().setStatus(done, 'success');
        } catch (err) {
          fail(err);
        }
      },

      openImport: () => set({ mode: 'import', status: null }),

      importCurl: (command) => {
        try {
          const { request, notes } = parseCurl(command);
          const item = get().selected();
          const collection =
            item?.type === 'collection' || item?.type === 'request' ? item.collection.name : (get().collections[0]?.name ?? 'Default');
          set({
            mode: 'edit',
            editor: { initial: editorValuesFrom(collection, { ...request, name: nameFor(request.method, request.url) }), target: null },
          });
          if (notes.length) get().setStatus(`Imported. Note: ${notes.join('; ')}`, 'warning');
          else get().setStatus('Imported. Check it, then F2 saves it.', 'info');
        } catch (err) {
          fail(err);
        }
      },

      saveEditor: async (values) => {
        const editor = get().editor;
        if (!editor) return false;

        const name = values.name.trim() || 'Untitled';
        const method = values.method.trim().toUpperCase() || 'GET';
        if (!/^[A-Z]+$/.test(method)) {
          get().setStatus(`Invalid method "${values.method}"`, 'error');
          return false;
        }
        let headers: Record<string, string>;
        try {
          headers = parseHeaderLines(values.headers.split('\n'));
        } catch (err) {
          fail(err);
          return false;
        }
        const collectionName = values.collection.trim() || 'Default';

        try {
          let target = get().collections.find((c) => c.name === collectionName);
          if (!target) {
            target = await collectionsStore.create(collectionName);
          }

          const requestId = editor.target?.requestId ?? newRequestId();
          const request: SavedRequest = {
            id: requestId,
            name,
            method,
            url: values.url.trim(),
            headers,
            ...(values.body.trim() ? { body: values.body } : {}),
          };

          const fresh = get().collections.find((c) => c.id === target!.id) ?? target;
          const exists = fresh.requests.some((r) => r.id === requestId);
          await persistCollection({
            ...fresh,
            requests: exists
              ? fresh.requests.map((r) => (r.id === requestId ? request : r))
              : [...fresh.requests, request],
          });

          // Moving between collections: remove the old copy only once the new one is saved.
          if (editor.target && editor.target.collectionId !== target.id) {
            const old = get().collections.find((c) => c.id === editor.target!.collectionId);
            if (old) {
              await persistCollection({ ...old, requests: old.requests.filter((r) => r.id !== requestId) });
            }
          }

          set((s) => ({ mode: 'browse', editor: null, expanded: { ...s.expanded, [target!.id]: true } }));
          focusItem((t) => t.type === 'request' && t.request.id === requestId && t.collection.id === target!.id);
          const plain = literalSecrets(request);
          if (plain.length) {
            get().setStatus(`Saved, but ${plain.join(', ')} ${plain.length > 1 ? 'are' : 'is'} stored as plain text. Use {{$env.NAME}} for secrets.`, 'warning');
          } else {
            get().setStatus(`Saved "${name}" to ${collectionName}`, 'success');
          }
          return true;
        } catch (err) {
          fail(err);
          return false;
        }
      },

      askDelete: () => {
        const item = get().selected();
        if (!item) return;
        const finish = (text: string) => {
          get().setCursor(get().cursor);
          get().setStatus(text, 'success');
        };

        if (item.type === 'request') {
          set({
            mode: 'confirm',
            confirm: {
              message: `Delete request "${item.request.name}"?`,
              onYes: async () => {
                const current = get().collections.find((c) => c.id === item.collection.id);
                if (!current) return;
                await persistCollection({ ...current, requests: current.requests.filter((r) => r.id !== item.request.id) });
                finish(`Deleted "${item.request.name}"`);
              },
            },
          });
        } else if (item.type === 'collection') {
          set({
            mode: 'confirm',
            confirm: {
              message: `Delete collection "${item.collection.name}" and its ${item.collection.requests.length} request(s)?`,
              onYes: async () => {
                await collectionsStore.remove(item.collection.id);
                set((s) => ({ collections: s.collections.filter((c) => c.id !== item.collection.id) }));
                finish(`Deleted collection "${item.collection.name}"`);
              },
            },
          });
        } else if (item.type === 'history') {
          const history = get().history.filter((_, i) => i !== item.index);
          set({ history });
          finish('Removed history entry');
          void saveHistory([...history].reverse(), historyFile).catch(fail);
        } else if (item.type === 'history-header' && item.count > 0) {
          set({
            mode: 'confirm',
            confirm: {
              message: `Clear all ${item.count} history entries?`,
              onYes: async () => {
                set({ history: [] });
                await saveHistory([], historyFile);
                finish('History cleared');
              },
            },
          });
        }
      },

      answerConfirm: async (yes) => {
        const confirm = get().confirm;
        set({ mode: 'browse', confirm: null });
        if (yes && confirm) {
          try {
            await confirm.onYes();
          } catch (err) {
            fail(err);
          }
        }
      },
    };
  });
}

export const StoreContext = createContext<StoreApi<AppState> | null>(null);

/** Reads from the store provided by <App>. */
export function useAppStore<T>(selector: (state: AppState) => T): T {
  const store = useContext(StoreContext);
  if (!store) throw new Error('useAppStore must be used inside <App>');
  return useStore(store, selector);
}

/** Direct access to the store's actions (stable across renders). */
export function useAppActions(): AppState {
  const store = useContext(StoreContext);
  if (!store) throw new Error('useAppActions must be used inside <App>');
  return store.getState();
}
