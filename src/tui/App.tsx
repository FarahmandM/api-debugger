import React, { useContext } from 'react';
import { Box, Text, useApp } from 'ink';
import type { StoreApi } from 'zustand';
import { shortPath } from '../core/collections.js';
import { AppState, StoreContext, useAppStore } from '../store/useAppStore.js';
import { useKeys } from './hooks/useKeys.js';
import { useTerminalSize } from './hooks/useTerminalSize.js';
import { Key } from './keys.js';
import { editText } from './textEdit.js';
import { truncate } from './theme.js';
import { sanitizeForTerminal } from '../core/sanitize.js';
import { CollectionTree } from './components/CollectionTree.js';
import { Inspector } from './components/Inspector.js';
import { Editor } from './components/Editor.js';
import { ImportCurl } from './components/ImportCurl.js';
import { Help } from './components/Help.js';
import { FKeyBar } from './components/FKeyBar.js';
import { confirmLines, StatusBar } from './components/StatusBar.js';

interface AppProps {
  store: StoreApi<AppState>;
}

export const App: React.FC<AppProps> = ({ store }) => (
  <StoreContext.Provider value={store}>
    <Screen />
  </StoreContext.Provider>
);

/** Digits 1–9 and 0 act as F1–F10, like Midnight Commander, for terminals that eat F-keys. */
const DIGIT_KEYS: Record<string, string> = {
  '1': 'f1', '2': 'f2', '3': 'f3', '4': 'f4', '5': 'f5', '6': 'f6', '7': 'f7', '8': 'f8', '9': 'f9', '0': 'f10',
};
const LETTER_KEYS: Record<string, string> = {
  '?': 'f1', E: 'environment', K: 'cookies', m: 'mark', s: 'f2', v: 'f3', e: 'f4', c: 'f5', i: 'f6', n: 'f7', d: 'f8', r: 'f9', q: 'f10', Q: 'f10',
};

const Screen: React.FC = () => {
  const { exit } = useApp();
  const { columns, rows } = useTerminalSize();
  const mode = useAppStore((s) => s.mode);
  const focus = useAppStore((s) => s.focus);
  const dataDir = useAppStore((s) => s.dataDir);
  const redact = useAppStore((s) => s.redact);
  const filter = useAppStore((s) => s.filter);
  const environment = useAppStore((s) => s.environment);
  const hasEnvironments = useAppStore((s) => s.environments.length > 0);
  // Hard to miss: requests sent now go to the real thing.
  const production = /^(prod|production|live)\b/i.test(environment ?? '');
  const store = useContext(StoreContext)!;

  // Title, status line and key bar take one row each.
  const question = useAppStore((s) => (s.mode === 'confirm' ? s.confirm?.message : undefined));
  const statusRows = question === undefined ? 1 : confirmLines(question, columns).length;
  const mainHeight = Math.max(6, rows - 2 - statusRows);
  // Two borders plus the pane title.
  const paneBody = mainHeight - 3;
  const leftWidth = Math.max(24, Math.min(48, Math.floor(columns * 0.32)));
  const rightWidth = columns - leftWidth;

  useKeys((key: Key) => {
    const actions = store.getState();
    if (actions.mode === 'edit' || actions.mode === 'import') return; // these handle their own keys
    if (actions.mode === 'help') return; // handles its own keys
    if (actions.mode === 'search') {
      const left = actions.focus === 'left';
      if (key.name === 'escape' || key.name === 'f10') return actions.clearSearch();
      if (key.name === 'return' || key.name === 'tab') return actions.acceptSearch();
      if (key.name === 'up') return left ? actions.moveCursor(-1) : actions.findNext(-1);
      if (key.name === 'down') return left ? actions.moveCursor(1) : actions.findNext(1);
      const value = left ? actions.filter : actions.find;
      const edited = editText({ value, cursor: value.length }, key, false);
      if (edited && edited.value !== value) actions.setSearch(edited.value);
      return;
    }
    // Here single letters do things: pasted text must not send, delete or approve anything.
    if (key.pasted) return;
    if (actions.mode === 'confirm') {
      const ch = key.name === 'text' ? key.input.toLowerCase() : '';
      // Only Y confirms; Enter means "No", as the [y/N] prompt says.
      if (ch === 'y') void actions.answerConfirm(true);
      else if (ch === 'n' || key.name === 'return' || key.name === 'escape' || key.name === 'f10') void actions.answerConfirm(false);
      return;
    }

    if (key.name === 'escape' && actions.sending) return actions.cancelSend();

    if (key.name === 'text' && (key.ctrl ? key.input === 'f' : key.input === '/')) return actions.openSearch();
    if (key.name === 'escape' && (actions.focus === 'left' ? actions.filter : actions.find)) return actions.clearSearch();
    // As in less and vim, while there is something to find.
    if (actions.focus === 'right' && actions.find && key.name === 'text' && !key.ctrl && /^[nN]$/.test(key.input)) {
      return actions.findNext(key.input === 'n' ? 1 : -1);
    }

    let name: string = key.name;
    if (key.name === 'text' && !key.ctrl) name = DIGIT_KEYS[key.input] ?? LETTER_KEYS[key.input] ?? 'text';

    switch (name) {
      case 'f1':
        return actions.toggleHelp();
      case 'f2':
        return void actions.send();
      case 'f3':
        return actions.cycleView();
      case 'f4':
        return actions.openEditor();
      case 'f5':
        return void actions.copyCurl();
      case 'f6':
        return actions.openImport();
      case 'f7':
        return actions.newRequest();
      case 'f8':
      case 'delete':
        return actions.askDelete();
      case 'f9':
        return actions.toggleRedact();
      case 'cookies':
        return actions.clearCookies();
      case 'mark':
        return actions.toggleMark();
      case 'environment':
        return void actions.cycleEnvironment();
      case 'f10':
        return exit();
      case 'tab':
      case 'shift-tab':
        return actions.toggleFocus();
    }

    if (actions.focus === 'left') {
      if (name === 'up' || (key.name === 'text' && key.input === 'k')) actions.moveCursor(-1);
      else if (name === 'down' || (key.name === 'text' && key.input === 'j')) actions.moveCursor(1);
      else if (name === 'pageup') actions.moveCursor(-paneBody);
      else if (name === 'pagedown') actions.moveCursor(paneBody);
      else if (name === 'home') actions.setCursor(0);
      else if (name === 'end') actions.setCursor(Number.MAX_SAFE_INTEGER);
      else if (name === 'return' || name === 'right') actions.activate();
      else if (name === 'left') actions.collapse();
    } else {
      if (name === 'up' || (key.name === 'text' && key.input === 'k')) actions.scrollBy(-1);
      else if (name === 'down' || (key.name === 'text' && key.input === 'j')) actions.scrollBy(1);
      else if (name === 'pageup') actions.scrollBy(-paneBody);
      else if (name === 'pagedown') actions.scrollBy(paneBody);
      else if (name === 'home') actions.scrollBy(-Number.MAX_SAFE_INTEGER);
      else if (name === 'left' || name === 'escape') actions.setFocus('left');
      else if (name === 'right' || name === 'return') actions.cycleView();
    }
  });

  return (
    <Box flexDirection="column" width={columns} height={rows}>
      <Box width={columns}>
        <Text backgroundColor={production ? 'red' : 'blue'} color="whiteBright" bold wrap="truncate-end">
          {` API Debugger  │  ${shortPath(dataDir)}  │  ${hasEnvironments ? `env ${environment ?? 'none'}  │  ` : ''}secrets ${redact ? 'masked' : 'VISIBLE'}`.padEnd(columns)}
        </Text>
      </Box>

      <Box height={mainHeight} width={columns}>
        {mode === 'edit' ? (
          <Editor width={columns} height={mainHeight} />
        ) : mode === 'import' ? (
          <ImportCurl width={columns} height={mainHeight} />
        ) : mode === 'help' ? (
          <Help width={columns} height={mainHeight} />
        ) : (
          <>
            <Pane title={filter ? truncate(`Collections /${sanitizeForTerminal(filter)}`, leftWidth - 4) : 'Collections'} width={leftWidth} height={mainHeight} active={focus === 'left'}>
              <CollectionTree width={leftWidth - 2} height={paneBody} active={focus === 'left'} />
            </Pane>
            <Pane title="Inspector" width={rightWidth} height={mainHeight} active={focus === 'right'}>
              <Inspector width={rightWidth - 2} height={paneBody} />
            </Pane>
          </>
        )}
      </Box>

      <StatusBar width={columns} />
      <FKeyBar width={columns} mode={mode} />
    </Box>
  );
};

const Pane: React.FC<{ title: string; width: number; height: number; active: boolean; children: React.ReactNode }> = ({
  title,
  width,
  height,
  active,
  children,
}) => (
  <Box
    flexDirection="column"
    width={width}
    height={height}
    borderStyle={active ? 'double' : 'single'}
    borderColor={active ? 'cyan' : 'gray'}
  >
    <Text bold color={active ? 'cyan' : 'gray'}>
      {` ${title} `}
    </Text>
    {children}
  </Box>
);
