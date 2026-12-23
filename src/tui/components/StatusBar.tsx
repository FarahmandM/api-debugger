import React from 'react';
import { Box, Text } from 'ink';
import { useAppStore } from '../../store/useAppStore.js';
import { truncate } from '../theme.js';

const TONES = { info: 'white', success: 'green', warning: 'yellow', error: 'red' } as const;

export const StatusBar: React.FC<{ width: number }> = ({ width }) => {
  const mode = useAppStore((s) => s.mode);
  const confirm = useAppStore((s) => s.confirm);
  const status = useAppStore((s) => s.status);
  const sending = useAppStore((s) => s.sending);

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
        {truncate(status?.text ?? 'Tab switches panes · ↑↓ move · Enter opens', width)}
      </Text>
    </Box>
  );
};
