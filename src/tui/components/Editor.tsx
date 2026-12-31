import React, { useContext, useRef, useState } from 'react';
import { Box, Text } from 'ink';
import { EditorValues, StoreContext, useAppStore } from '../../store/useAppStore.js';
import { useKeys } from '../hooks/useKeys.js';
import { editText, TextState } from '../textEdit.js';
import { HTTP_METHODS } from '../../core/types.js';
import { maskControls } from '../../core/sanitize.js';
import { methodColor, truncate } from '../theme.js';

const FIELDS: { id: keyof EditorValues; label: string; multiline: boolean; hint?: string }[] = [
  { id: 'collection', label: 'Collection', multiline: false, hint: 'a new name creates a collection' },
  { id: 'folder', label: 'Folder', multiline: false, hint: 'e.g. Users/Admin' },
  { id: 'name', label: 'Name', multiline: false },
  { id: 'method', label: 'Method', multiline: false, hint: '←/→ on an empty field cycles methods' },
  { id: 'url', label: 'URL', multiline: false, hint: '{{var}} reads environment.json' },
  { id: 'auth', label: 'Auth', multiline: false, hint: 'bearer {{token}} · basic user:password · apikey X-Key: {{key}} · oauth2 …' },
  { id: 'headers', label: 'Headers', multiline: true, hint: 'one "Name: value" per line' },
  { id: 'body', label: 'Body', multiline: true },
  { id: 'form', label: 'Form', multiline: true, hint: 'name=value or name=@file, one per line, instead of a body' },
  { id: 'checks', label: 'Checks', multiline: true, hint: 'status == 200, json.id exists, duration < 500' },
  { id: 'save', label: 'Save', multiline: true, hint: 'token = json.access_token, then use {{token}}' },
  { id: 'retry', label: 'Retry', multiline: false, hint: '10 every 2s, until its checks pass' },
];

type Fields = Record<keyof EditorValues, TextState>;

function renderWithCursor(raw: string, cursor: number | null, width: number): React.ReactNode {
  const text = maskControls(raw);
  if (cursor === null) return truncate(text, width) || ' ';
  // Keep the cursor visible in long lines.
  const start = Math.max(0, cursor - width + 2);
  const view = text.slice(start, start + width - 1);
  const at = cursor - start;
  return (
    <>
      {view.slice(0, at)}
      <Text inverse>{view[at] ?? ' '}</Text>
      {view.slice(at + 1)}
    </>
  );
}

export const Editor: React.FC<{ width: number; height: number }> = ({ width, height }) => {
  const store = useContext(StoreContext)!;
  const editor = useAppStore((s) => s.editor);
  // Refs hold the live values: a paste delivers many keys before React re-renders.
  const fieldsRef = useRef<Fields>(
    Object.fromEntries(
      FIELDS.map((f) => [f.id, { value: (editor!.initial[f.id] ?? ''), cursor: (editor!.initial[f.id] ?? '').length }])
    ) as Fields
  );
  const focusRef = useRef(0);
  const [, rerender] = useState(0);
  const fields = fieldsRef.current;
  const focus = focusRef.current;
  const setFields = (update: (all: Fields) => Fields) => {
    fieldsRef.current = update(fieldsRef.current);
    rerender((n) => n + 1);
  };
  const setFocus = (update: (f: number) => number) => {
    focusRef.current = update(focusRef.current);
    rerender((n) => n + 1);
  };
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    const values = Object.fromEntries(FIELDS.map((f) => [f.id, fieldsRef.current[f.id].value])) as unknown as EditorValues;
    const ok = await store.getState().saveEditor(values);
    if (!ok) setSaving(false);
  };

  useKeys((key) => {
    const fields = fieldsRef.current;
    const field = FIELDS[focusRef.current];
    if (key.name === 'escape' || key.name === 'f10') return store.getState().cancelEditor();
    if (key.name === 'f2' || (key.ctrl && key.input === 's')) return void save();
    if (key.name === 'tab') return setFocus((f) => (f + 1) % FIELDS.length);
    if (key.name === 'shift-tab') return setFocus((f) => (f - 1 + FIELDS.length) % FIELDS.length);

    // Method: cycle through common methods with ←/→ when the field is empty or a known method.
    if (field.id === 'method' && (key.name === 'left' || key.name === 'right')) {
      const current = fields.method.value.toUpperCase();
      const idx = HTTP_METHODS.indexOf(current as (typeof HTTP_METHODS)[number]);
      if (idx !== -1 || current === '') {
        const next = HTTP_METHODS[(idx + (key.name === 'right' ? 1 : HTTP_METHODS.length - 1)) % HTTP_METHODS.length];
        setFields((all) => ({ ...all, method: { value: next, cursor: next.length } }));
        return;
      }
    }

    const edited = editText(fields[field.id], key, field.multiline);
    if (edited) {
      setFields((all) => ({ ...all, [field.id]: field.id === 'method' ? { ...edited, value: edited.value.toUpperCase() } : edited }));
      return;
    }
    if (key.name === 'down' || key.name === 'return') setFocus((f) => Math.min(FIELDS.length - 1, f + 1));
    else if (key.name === 'up') setFocus((f) => Math.max(0, f - 1));
  });

  if (!editor) return null;

  // Cursor marker, space, longest label, then a gap before the value.
  const labelWidth = 2 + Math.max(...FIELDS.map((f) => f.label.length)) + 2;
  const inner = width - 4;
  const valueWidth = Math.max(10, inner - labelWidth);
  // Fixed rows: border (2), title + blank (2), single-line fields, and per
  // multi-line field a margin, a label and its box border (4).
  // Only some multi-line fields are open at a time, so it fits small terminals.
  const activeId = FIELDS[focus].id;
  const open: (keyof EditorValues)[] = ['form', 'checks', 'save'].includes(activeId) ? [activeId] : height >= 25 ? ['headers', 'body'] : [activeId === 'body' ? 'body' : 'headers'];
  const multiFields = open.length;
  const fixedRows = 2 + 2 + (FIELDS.length - multiFields) + multiFields * 4 + 1;
  const multiRows = Math.max(1, Math.floor((height - fixedRows) / multiFields));
  // Short on rows: first without blank lines, then only the fields around the active one.
  const compact = height < fixedRows;
  const collapsed = FIELDS.map((_, i) => i).filter((i) => !open.includes(FIELDS[i].id));
  const roomFor = Math.max(1, height - 7); // border, title, and the open field with one line
  const near = new Set(compact ? collapsed.sort((a, b) => Math.abs(a - focus) - Math.abs(b - focus)).slice(0, roomFor) : collapsed);

  return (
    <Box flexDirection="column" width={width} height={height} borderStyle="double" borderColor="cyan" paddingX={1}>
      <Text bold color="cyan">
        {editor.target ? 'Edit request' : 'New request'}
        <Text dimColor>{'  F2 / Ctrl+S save · Esc cancel · Tab next field'}</Text>
      </Text>
      {!compact && <Text> </Text>}
      {FIELDS.map((f, i) => {
        if (!open.includes(f.id) && !near.has(i)) return null;
        const active = i === focus;
        const state = fields[f.id];
        const label = (
          <Text bold={active} color={active ? 'yellow' : 'gray'}>
            {`${active ? '›' : ' '} ${f.label}`.padEnd(labelWidth)}
          </Text>
        );

        if (!f.multiline) {
          const color = f.id === 'method' ? methodColor(state.value) : undefined;
          return (
            <Box key={f.id}>
              {label}
              <Text color={color} wrap="truncate-end">
                {renderWithCursor(state.value, active ? state.cursor : null, valueWidth)}
              </Text>
              {active && f.hint && !state.value && <Text dimColor>{` ${f.hint}`}</Text>}
            </Box>
          );
        }

        const lines = state.value.split('\n');
        if (!open.includes(f.id)) {
          const used = lines.filter((l) => l.trim()).length;
          return (
            <Box key={f.id}>
              {label}
              <Text dimColor wrap="truncate-end">{used ? `${used} line${used > 1 ? 's' : ''}` : '-'}</Text>
            </Box>
          );
        }
        const cursorLine = state.value.slice(0, state.cursor).split('\n').length - 1;
        const cursorCol = state.cursor - (state.value.lastIndexOf('\n', state.cursor - 1) + 1);
        const first = Math.max(0, Math.min(cursorLine - multiRows + 1, lines.length - multiRows));
        const shown = lines.slice(first, first + multiRows);
        return (
          <Box key={f.id} flexDirection="column" marginTop={compact ? 0 : 1}>
            <Box>
              {label}
              <Text dimColor>
                {f.hint ?? ''}
                {lines.length > multiRows ? `  (${lines.length} lines)` : ''}
              </Text>
            </Box>
            <Box flexDirection="column" borderStyle="single" borderColor={active ? 'yellow' : 'gray'} height={multiRows + 2}>
              {shown.map((line, j) => (
                <Text key={first + j} wrap="truncate-end">
                  {renderWithCursor(line, active && first + j === cursorLine ? cursorCol : null, inner - 2)}
                </Text>
              ))}
            </Box>
          </Box>
        );
      })}
    </Box>
  );
};
