import React, { useContext, useEffect, useMemo } from 'react';
import { Box, Text } from 'ink';
import { useAppStore, resultKey, InspectorView, AppState, StoreContext } from '../../store/useAppStore.js';
import { LogData } from '../../core/types.js';
import { containsRedacted, redactBody, redactHeaders, redactLog, redactUrl, redactValues } from '../../core/redactor.js';
import { shortPath } from '../../core/collections.js';
import { formatBody } from '../../core/body.js';
import { redactForm } from '../../core/form.js';
import { describeAuth, withCollectionAuth } from '../../core/auth.js';
import { describeCheck } from '../../core/checks.js';
import { diffLogs, formatDiffEntry } from '../../core/diff.js';
import { sanitizeForTerminal as clean } from '../../core/sanitize.js';
import { methodColor, statusColor, truncate } from '../theme.js';
import { findInLines, Match, MAX_MATCHES, wrapIndex } from '../search.js';

export interface Line {
  text: string;
  color?: string;
  bold?: boolean;
  dim?: boolean;
}

interface Shown {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: unknown;
  log?: LogData;
}

function bodyLines(body: unknown): Line[] {
  const text = formatBody(body);
  if (!text) return [{ text: '(empty)', dim: true }];
  return clean(text).split('\n').map((t) => ({ text: t }));
}

function headerLines(headers: Record<string, string>): Line[] {
  const entries = Object.entries(headers);
  if (!entries.length) return [{ text: '(none)', dim: true }];
  return entries.map(([k, v]) => ({ text: clean(`${k}: ${v}`) }));
}

/** Builds the lines the inspector shows for the selected item and tab. */
export function inspectorLines(state: AppState, view: InspectorView): { title?: Shown; lines: Line[] } {
  const item = state.selected();
  if (!item) return { lines: [{ text: 'Nothing selected.', dim: true }] };

  if (item.type === 'collection') {
    return {
      lines: [
        { text: clean(item.collection.name), bold: true },
        { text: clean(`${item.collection.requests.length} request(s) · ${shortPath(state.dataDir)}/collections/${item.collection.id}.json`), dim: true },
        ...(item.collection.auth ? [{ text: clean(`Auth: ${state.redact ? describeAuth(item.collection.auth) : item.collection.auth}`) }] : []),
        { text: '' },
        { text: 'Enter collapses/expands · F7 adds a request · F8 deletes the collection', dim: true },
      ],
    };
  }
  if (item.type === 'folder') {
    return {
      lines: [
        { text: clean(item.path), bold: true },
        { text: clean(`${item.count} request(s) in ${item.collection.name}`), dim: true },
        { text: '' },
        { text: 'Enter collapses/expands · F7 adds a request · F8 deletes the folder', dim: true },
      ],
    };
  }
  if (item.type === 'history-header') {
    return {
      lines: [
        { text: `History (${item.count})`, bold: true },
        { text: `Every request sent from the TUI is kept in ${shortPath(state.dataDir)}/history.json.`, dim: true },
        { text: 'F8 clears it.', dim: true },
      ],
    };
  }

  let shown: Shown;
  if (item.type === 'request') {
    const { request } = item;
    shown = {
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: request.body,
      log: state.results[resultKey(item.collection.id, request.id)],
    };
  } else {
    const { request } = item.entry;
    shown = { method: request.method, url: request.url, headers: request.headers, body: request.body, log: item.entry };
  }

  if (state.redact) {
    shown = {
      ...shown,
      url: redactUrl(shown.url),
      headers: redactHeaders(shown.headers),
      body: redactBody(shown.body),
      log: shown.log ? redactValues(redactLog(shown.log), state.secretValues) : undefined,
    };
  }

  let lines: Line[] = [];
  const log = shown.log;

  const saved = item.type === 'request' ? item.request : undefined;
  if (view === 'request') {
    lines.push({ text: 'Headers', bold: true, color: 'cyan' }, ...headerLines(shown.headers), { text: '' });
    // concat, not push(...): a big body has more lines than a call can have arguments.
    const section = (title: string, texts: string[]) =>
      lines.push({ text: title, bold: true, color: 'cyan' }, ...texts.map((t) => ({ text: clean(t) })));
    const auth = item.type === 'request' ? withCollectionAuth(item.collection, item.request).auth : undefined;
    if (auth) {
      section('Auth', [(state.redact ? describeAuth(auth) : auth) + (saved?.auth ? '' : '  (from the collection)')]);
      lines.push({ text: '' });
    }
    if (saved?.form) section('Form', state.redact ? redactForm(saved.form) : saved.form);
    else {
      lines.push({ text: 'Body', bold: true, color: 'cyan' });
      lines = lines.concat(bodyLines(shown.body));
    }
    if (saved?.checks) {
      lines.push({ text: '' });
      section('Checks', state.redact ? saved.checks.map(describeCheck) : saved.checks);
    }
    if (saved?.save) {
      lines.push({ text: '' });
      section('Save as variables', Object.entries(saved.save).map(([name, source]) => `${name} = ${source}`));
    }
    if (saved?.retry) {
      lines.push({ text: '' });
      section('Retry', [`${saved.retry}, until it passes`]);
    }
  } else if (!log) {
    lines.push({ text: 'Not sent yet. Press F2 to send.', dim: true });
  } else if (view === 'diff' && state.marked) {
    const marked = state.redact ? redactValues(redactLog(state.marked), state.secretValues) : state.marked;
    lines.push(
      { text: clean(`Compared with ${marked.request.method} ${marked.request.url}`), bold: true, color: 'cyan' },
      { text: `${marked.response.status} · ${new Date(marked.timestamp).toLocaleString()} · m removes the mark`, dim: true },
      { text: '' }
    );
    const entries = diffLogs(marked, log, { headers: true });
    if (!entries.length) lines.push({ text: 'No differences.', color: 'green' });
    const colors = { added: 'green', removed: 'red', changed: 'yellow' };
    for (const entry of entries) lines.push({ text: clean(formatDiffEntry(entry)), color: colors[entry.kind] });
    if (containsRedacted(marked.response) || containsRedacted(log.response)) {
      lines.push({ text: '' }, { text: "Masked values can't be compared.", dim: true });
    }
  } else if (view === 'response') {
    if (log.error) {
      lines.push({ text: clean(`✖ ${log.error}`), color: 'red', bold: true });
    } else {
      lines.push({ text: clean(`${log.response.status} ${log.response.statusText}`), color: statusColor(log.response.status), bold: true });
    }
    lines.push({ text: `${log.duration}ms · ${new Date(log.timestamp).toLocaleString()}`, dim: true }, { text: '' });
    const checks = item.type === 'request' ? (state.checkResults[resultKey(item.collection.id, item.request.id)] ?? []) : [];
    if (checks.length) {
      for (const c of redactValues(checks, state.redact ? state.secretValues : [])) {
        lines.push({ text: clean(`${c.ok ? '✓' : '✗'} ${c.check}${c.message ? `: ${c.message}` : ''}`), color: c.ok ? 'green' : 'red' });
      }
      lines.push({ text: '' });
    }
    if (!log.error) lines = lines.concat(bodyLines(log.response.body));
    else if (log.response.body !== undefined) {
      lines.push({ text: `Received before the failure (status ${log.response.status}):`, dim: true });
      lines = lines.concat(bodyLines(log.response.body));
    }
  } else {
    lines.push({ text: 'Response headers', bold: true, color: 'cyan' }, ...headerLines(log.response.headers));
    if (log.request.jarCookies?.length) {
      lines.push({ text: '' }, { text: 'Cookies sent from the jar', bold: true, color: 'cyan' }, ...log.request.jarCookies.map((c) => ({ text: clean(c) })));
    }
    if (log.request.headers && Object.keys(log.request.headers).length) {
      lines.push({ text: '' }, { text: 'Sent headers', bold: true, color: 'cyan' }, ...headerLines(log.request.headers));
    }
  }

  return { title: { ...shown, method: clean(shown.method) }, lines };
}

const TABS: { id: InspectorView; label: string }[] = [
  { id: 'request', label: 'Request' },
  { id: 'response', label: 'Response' },
  { id: 'headers', label: 'Headers' },
];
const DIFF_TAB: (typeof TABS)[number] = { id: 'diff', label: 'Diff' };

/** A line with its matches marked; shifted sideways when the current match would be cut off. */
function highlighted(text: string, matches: Match[], current: Match | undefined, width: number): React.ReactNode {
  let from = 0;
  if (current && current.start + current.length > width - 1) {
    from = Math.max(0, Math.min(current.start - 1, current.start + current.length - Math.floor(width * 0.75)));
  }
  const parts: React.ReactNode[] = from > 0 ? ['…'] : [];
  let at = from > 0 ? from + 1 : 0;
  // Nothing beyond the pane is drawn, however long the line is.
  const end = Math.min(text.length, from + width + 1);
  for (const m of matches) {
    if (m.start + m.length <= at) continue;
    if (m.start >= end) break;
    const start = Math.max(m.start, at);
    parts.push(text.slice(at, start));
    parts.push(
      <Text key={m.start} backgroundColor={m === current ? 'yellow' : 'gray'} color={m === current ? 'black' : 'whiteBright'}>
        {text.slice(start, m.start + m.length)}
      </Text>
    );
    at = m.start + m.length;
  }
  parts.push(text.slice(at, Math.max(at, end)));
  return parts;
}

export const Inspector: React.FC<{ width: number; height: number }> = ({ width, height }) => {
  const state = useAppStore((s) => s);
  const { view, scroll } = state;
  // Formatting and masking a large body is slow: not on every scroll or status change.
  const { title, lines } = useMemo(
    () => inspectorLines(state, view),
    [view, state.redact, state.secretValues, state.cursor, state.collections, state.history, state.expanded, state.results, state.checkResults, state.marked]
  );

  const store = useContext(StoreContext)!;
  const matches = useMemo(() => findInLines(lines, state.find), [lines, state.find]);
  const position = wrapIndex(state.findIndex, matches.length);
  const current: Match | undefined = matches[position];

  const headerRows = title ? 3 : 0;
  const bodyHeight = Math.max(1, height - headerRows);
  const maxScroll = Math.max(0, lines.length - bodyHeight);
  const offset = Math.min(scroll, maxScroll);
  const visible = lines.slice(offset, offset + bodyHeight);

  // Scroll to a match when it becomes the current one, not on every render:
  // you can still scroll away from it.
  useEffect(() => {
    if (!current) return;
    const { scroll: now } = store.getState();
    const top = Math.min(now, maxScroll);
    if (current.line < top || current.line >= top + bodyHeight) {
      store.setState({ scroll: Math.max(0, Math.min(maxScroll, current.line - Math.floor(bodyHeight / 2))) });
    }
  }, [current, state.findIndex]);
  const more = lines.length > bodyHeight;

  const byLine = new Map<number, Match[]>();
  for (const m of matches) {
    if (m.line >= offset + bodyHeight) break; // matches are in line order
    if (m.line >= offset) {
      const same = byLine.get(m.line);
      if (same) same.push(m);
      else byLine.set(m.line, [m]);
    }
  }

  return (
    <Box flexDirection="column" width={width} height={height} overflow="hidden">
      {title && (
        <>
          <Text wrap="truncate-end">
            <Text bold color={methodColor(title.method)}>
              {title.method}
            </Text>{' '}
            {truncate(clean(title.url) || '(no URL)', width - title.method.length - 1)}
          </Text>
          <Text wrap="truncate-end">
            {(state.marked ? [...TABS, DIFF_TAB] : TABS).map((tab) => (
              <Text key={tab.id} inverse={tab.id === view} color={tab.id === view ? 'cyan' : 'gray'}>
                {` ${tab.label} `}
              </Text>
            ))}
            {state.find && (
              <Text color={current ? 'yellow' : 'red'}>
                {current ? `  match ${position + 1}/${matches.length}${matches.length >= MAX_MATCHES ? '+' : ''}` : '  no match'}
              </Text>
            )}
            {more && <Text dimColor>{`  ${offset + 1}-${offset + visible.length}/${lines.length}`}</Text>}
          </Text>
          <Text dimColor>{'─'.repeat(Math.max(0, width))}</Text>
        </>
      )}
      {visible.map((line, i) => (
        <Text key={offset + i} color={line.color} bold={line.bold} dimColor={line.dim} wrap="truncate-end">
          {byLine.has(offset + i)
            ? highlighted(line.text, byLine.get(offset + i)!, current?.line === offset + i ? current : undefined, width)
            : line.text || ' '}
        </Text>
      ))}
    </Box>
  );
};
