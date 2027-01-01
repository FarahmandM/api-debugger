import React, { useContext, useRef, useState } from 'react';
import { Box, Text } from 'ink';
import { StoreContext } from '../../store/useAppStore.js';
import { useKeys } from '../hooks/useKeys.js';

const ROWS: [string, string][] = [
  ['Tab', 'Switch between Collections and Inspector'],
  ['↑ ↓ / j k', 'Move the cursor (left) or scroll (right)'],
  ['PgUp PgDn Home End', 'Jump'],
  ['Enter / →', 'Expand a folder, open a request, or cycle Inspector tabs'],
  ['←', 'Collapse / go to the parent folder / back to the tree'],
  ['/  Ctrl+F', 'Filter the tree, or find text in the Inspector (Esc clears)'],
  ['n  N', 'Next / previous match in the Inspector'],
  ['F1  ?', 'This help'],
  ['F2  s', 'Send the selected request (or re-send a history entry)'],
  ['Esc', 'Cancel the request being sent'],
  ['F3  v', 'Cycle Inspector tabs: Request → Response → Headers (→ Diff)'],
  ['m', 'Mark a response, then compare others with it in the Diff tab'],
  ['F4  e', 'Edit the request (on history: save it to a collection)'],
  ['F5  c', 'Copy the request as a curl command'],
  ['F6  i', 'Import a curl command'],
  ['F7  n', 'New request'],
  ['F8  d  Del', 'Delete the request, collection or history entry'],
  ['F9  r', 'Show or mask secrets'],
  ['E', 'Switch environment (environments/*.json)'],
  ['K', 'Clear cookies and OAuth tokens'],
  ['q  F10  Ctrl+C', 'Quit (many terminals use F10 themselves)'],
];

const NOTE =
  'Digits 1–9 and 0 work as F1–F10. Everything is saved in ~/.api-debugger, or in .api-debugger of the current folder if it has one: create it for collections that belong to a project. ' +
  'Use {{name}} in URLs, headers and bodies to read variables from environment.json there, or {{$env.NAME}} for environment variables.';

/** Splits text at spaces into lines of at most `width` characters. */
function wrapWords(text: string, width: number): string[] {
  const lines = [''];
  for (const word of text.split(' ')) {
    const last = lines[lines.length - 1];
    if (last && last.length + 1 + word.length > width) lines.push(word);
    else lines[lines.length - 1] = last ? `${last} ${word}` : word;
  }
  return lines;
}

export const Help: React.FC<{ width: number; height: number }> = ({ width, height }) => {
  const store = useContext(StoreContext)!;
  const lines: [string, string][] = [...ROWS, ['', ''], ...wrapWords(NOTE, Math.max(20, width - 4)).map((l): [string, string] => ['', l])];
  const visible = Math.max(1, height - 3); // border and title
  const last = Math.max(0, lines.length - visible);
  const top = useRef(0);
  const [, rerender] = useState(0);

  useKeys((key) => {
    const by: Record<string, number> = { up: -1, down: 1, pageup: -visible, pagedown: visible, k: -1, j: 1 };
    const move = by[key.name === 'text' ? key.input : key.name];
    if (!move || !last) return store.getState().toggleHelp(); // any other key closes help
    top.current = Math.max(0, Math.min(last, top.current + move));
    rerender((n) => n + 1);
  });

  const first = Math.min(top.current, last);
  return (
    <Box flexDirection="column" width={width} height={height} borderStyle="double" borderColor="cyan" paddingX={1}>
      <Text bold color="cyan">
        Keys
        {last > 0 && <Text dimColor>{`  ↑↓ scroll (${first + 1}–${first + visible} of ${lines.length})`}</Text>}
      </Text>
      {lines.slice(first, first + visible).map(([keys, desc], i) => (
        <Text key={first + i} wrap="truncate-end" dimColor={!keys}>
          {keys ? <Text bold color="yellow">{keys.padEnd(20)}</Text> : null}
          {desc || ' '}
        </Text>
      ))}
    </Box>
  );
};
