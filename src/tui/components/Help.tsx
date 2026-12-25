import React from 'react';
import { Box, Text } from 'ink';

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
  ['F3  v', 'Cycle Inspector tabs: Request → Response → Headers'],
  ['F4  e', 'Edit the request (on history: save it to a collection)'],
  ['F5  c', 'Copy the request as a curl command'],
  ['F6  i', 'Import a curl command'],
  ['F7  n', 'New request'],
  ['F8  d  Del', 'Delete the request, collection or history entry'],
  ['F9  r', 'Show or mask secrets'],
  ['E', 'Switch environment (environments/*.json)'],
  ['F10 q  Ctrl+C', 'Quit'],
];

export const Help: React.FC<{ width: number; height: number }> = ({ width, height }) => (
  <Box flexDirection="column" width={width} height={height} borderStyle="double" borderColor="cyan" paddingX={1}>
    <Text bold color="cyan">
      Keys
    </Text>
    {ROWS.map(([keys, desc]) => (
      <Text key={keys} wrap="truncate-end">
        <Text bold color="yellow">
          {keys.padEnd(20)}
        </Text>
        {desc}
      </Text>
    ))}
    <Text> </Text>
    <Text dimColor wrap="wrap">
      Digits 1–9 and 0 work as F1–F10. Collections live in .api-debugger/collections/*.json and can be committed.
      Use {'{{name}}'} in URLs, headers and bodies to read variables from .api-debugger/environment.json, or{' '}
      {'{{$env.NAME}}'} for environment variables.
    </Text>
  </Box>
);
