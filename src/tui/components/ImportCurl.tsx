import React, { useContext, useRef, useState } from 'react';
import { Box, Text } from 'ink';
import { StoreContext } from '../../store/useAppStore.js';
import { useKeys } from '../hooks/useKeys.js';
import { editText, TextState } from '../textEdit.js';
import { sanitizeForTerminal } from '../../core/sanitize.js';

/** A box to paste a curl command into. Nothing is sent or saved: it opens in the editor. */
export const ImportCurl: React.FC<{ width: number; height: number }> = ({ width, height }) => {
  const store = useContext(StoreContext)!;
  // A ref, because a paste delivers many keys before React re-renders.
  const stateRef = useRef<TextState>({ value: '', cursor: 0 });
  const [, rerender] = useState(0);

  useKeys((key) => {
    if (key.name === 'escape' || key.name === 'f10') return store.getState().cancelEditor();
    if (key.name === 'f2' || (key.ctrl && key.input === 's')) return void store.getState().importCurl(stateRef.current.value);
    const typed = key.name === 'tab' ? { ...key, name: 'text' as const, input: ' ' } : key;
    const edited = editText(stateRef.current, typed, true);
    if (!edited) return;
    stateRef.current = edited;
    rerender((n) => n + 1);
  });

  const { value, cursor } = stateRef.current;
  const inner = Math.max(10, width - 4);
  const rows = Math.max(1, height - 5);
  // Wrap by hand to keep the cursor line in view.
  const lines: { text: string; cursor: number | null }[] = [];
  let start = 0;
  for (const line of value.split('\n')) {
    for (let at = 0; at === 0 || at <= line.length; at += inner) {
      const end = Math.min(at + inner, line.length);
      const here = cursor >= start + at && (cursor < start + at + inner) && cursor <= start + line.length;
      lines.push({ text: line.slice(at, end), cursor: here ? cursor - start - at : null });
    }
    start += line.length + 1;
  }
  const cursorRow = lines.findIndex((l) => l.cursor !== null);
  const first = Math.max(0, cursorRow - rows + 1);
  const clean = (text: string) => sanitizeForTerminal(text);

  return (
    <Box flexDirection="column" width={width} height={height} borderStyle="double" borderColor="cyan" paddingX={1}>
      <Text bold color="cyan" wrap="truncate-end">
        Import cURL
        <Text dimColor>{'  Paste a curl command, then F2 / Ctrl+S · Esc cancel'}</Text>
      </Text>
      <Text> </Text>
      {lines.slice(first, first + rows).map((line, i) => (
        <Text key={first + i} wrap="truncate-end">
          {line.cursor === null ? (
            clean(line.text) || ' '
          ) : (
            <>
              {clean(line.text.slice(0, line.cursor))}
              <Text inverse>{clean(line.text[line.cursor] ?? ' ')}</Text>
              {clean(line.text.slice(line.cursor + 1))}
            </>
          )}
        </Text>
      ))}
    </Box>
  );
};
