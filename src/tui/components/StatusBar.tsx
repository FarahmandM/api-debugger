import React from 'react';
import { Box, Text } from 'ink';
import { useAppStore } from '../../store/useAppStore.js';
import { sanitizeForTerminal as clean } from '../../core/sanitize.js';
import { truncate } from '../theme.js';

const TONES = { info: 'white', success: 'green', warning: 'yellow', error: 'red' } as const;

export const StatusBar: React.FC<{ width: number }> = ({ width }) => {
  const mode = useAppStore((s) => s.mode);
  const confirm = useAppStore((s) => s.confirm);
  const status = useAppStore((s) => s.status);
  const focus = useAppStore((s) => s.focus);
  const filter = useAppStore((s) => s.filter);
  const find = useAppStore((s) => s.find);
  const sending = useAppStore((s) => s.sending);

  if (mode === 'search') {
    // The end stays visible when the text is wider than the line.
    const label = focus === 'left' ? 'Filter requests: ' : 'Find in this tab: ';
    const text = clean(focus === 'left' ? filter : find);
    return (
      <Box width={width}>
        <Text color="yellow" wrap="truncate-end">
          {label}
          <Text color="whiteBright">{text.slice(-Math.max(1, width - label.length - 1))}</Text>
          <Text inverse> </Text>
        </Text>
      </Box>
    );
  }

  if (mode === 'confirm' && confirm) {
    return (
      <Box width={width}>
        <Text bold color="yellow" wrap="truncate-end">
          {truncate(`${confirm.message} [y/N]`, width)}
        </Text>
      </Box>
    );
  }

  return (
    <Box width={width}>
      <Text color={sending ? 'yellow' : status ? TONES[status.tone] : 'gray'} wrap="truncate-end">
        {truncate(status?.text ?? 'Tab switches panes · ↑↓ move · Enter opens · / searches', width)}
      </Text>
    </Box>
  );
};
