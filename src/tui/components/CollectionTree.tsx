import React from 'react';
import { Box, Text } from 'ink';
import { sanitizeForTerminal as clean } from '../../core/sanitize.js';
import { useAppStore, TreeItem } from '../../store/useAppStore.js';
import { methodColor, statusColor, truncate } from '../theme.js';

interface CollectionTreeProps {
  width: number;
  height: number;
  active: boolean;
}

function timeOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toTimeString().slice(0, 8);
}

/** "2/14" while a filter hides some, otherwise "14". */
const count = (all: number, shown = all) => (shown === all ? `${all}` : `${shown}/${all}`);

const Row: React.FC<{ item: TreeItem; width: number; selected: boolean; active: boolean }> = ({
  item,
  width,
  selected,
  active,
}) => {
  const highlight = selected ? { inverse: active, underline: !active } : {};

  if (item.type === 'collection' || item.type === 'folder' || item.type === 'history-header') {
    const arrow = item.expanded ? '▾' : '▸';
    const label =
      item.type === 'collection'
        ? `${arrow} ${clean(item.collection.name)} (${count(item.collection.requests.length, item.shown)})`
        : item.type === 'folder'
          ? `${'  '.repeat(item.depth)}${arrow} ${clean(item.name)} (${count(item.count, item.shown)})`
          : `${arrow} History (${count(item.count, item.shown)})`;
    return (
      <Text bold={item.type !== 'folder'} color={item.type === 'history-header' ? 'gray' : 'cyanBright'} {...highlight} wrap="truncate-end">
        {truncate(label, width).padEnd(width)}
      </Text>
    );
  }

  if (item.type === 'request') {
    const method = clean(item.request.method).padEnd(7);
    // Deep folders still leave room for the name.
    const indent = '  '.repeat(Math.min(item.depth, Math.max(1, Math.floor(width / 6))));
    const rest = width - indent.length - method.length;
    return (
      <Text {...highlight} wrap="truncate-end">
        {indent}
        <Text color={methodColor(item.request.method)}>{method}</Text>
        {truncate(clean(item.request.name), rest).padEnd(Math.max(0, rest))}
      </Text>
    );
  }

  const { entry } = item;
  const status = entry.error ? 'ERR' : String(entry.response.status);
  const time = timeOf(entry.timestamp);
  let target = entry.request.url;
  try {
    const u = new URL(entry.request.url);
    target = u.pathname + u.search;
  } catch {
    /* show the raw url */
  }
  const rest = width - 2 - 4 - 7 - (time.length + 1);
  return (
    <Text {...highlight} wrap="truncate-end">
      {'  '}
      <Text color={statusColor(entry.error ? 0 : entry.response.status)}>{status.padEnd(4)}</Text>
      <Text color={methodColor(entry.request.method)}>{clean(entry.request.method).padEnd(7)}</Text>
      {truncate(clean(target), rest).padEnd(Math.max(0, rest))}
      <Text dimColor> {time}</Text>
    </Text>
  );
};

export const CollectionTree: React.FC<CollectionTreeProps> = ({ width, height, active }) => {
  const collections = useAppStore((s) => s.collections);
  const history = useAppStore((s) => s.history);
  const expanded = useAppStore((s) => s.expanded);
  const cursor = useAppStore((s) => s.cursor);
  const filter = useAppStore((s) => s.filter);
  const redact = useAppStore((s) => s.redact);
  const tree = useAppStore((s) => s.tree);
  // Recompute when the inputs change.
  const items = React.useMemo(() => tree(), [tree, collections, history, expanded, filter, redact]);

  const visible = Math.max(1, height);
  const start = Math.max(0, Math.min(cursor - Math.floor(visible / 2), items.length - visible));

  return (
    <Box flexDirection="column" width={width} height={height} overflow="hidden">
      {collections.length === 0 && history.length === 0 && (
        <Text dimColor wrap="truncate-end">
          {truncate(' No collections yet. F7 creates a request.', width)}
        </Text>
      )}
      {filter && items.length === 0 && (
        <Text dimColor wrap="truncate-end">
          {truncate(' No matches. Esc shows everything.', width)}
        </Text>
      )}
      {items.slice(start, start + visible).map((item, i) => (
        <Row key={start + i} item={item} width={width} selected={start + i === cursor} active={active} />
      ))}
    </Box>
  );
};
