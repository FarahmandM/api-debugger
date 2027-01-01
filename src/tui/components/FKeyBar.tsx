import React from 'react';
import { Box, Text } from 'ink';
import type { Mode } from '../../store/useAppStore.js';

const BROWSE: [string, string][] = [
  ['1', 'Help'],
  ['2', 'Send'],
  ['3', 'View'],
  ['4', 'Edit'],
  ['5', 'Copy'],
  ['6', 'Import'],
  ['7', 'New'],
  ['8', 'Del'],
  ['9', 'Redact'],
  ['q', 'Quit'], // not 10: many terminals open their own menu with F10
];

const EDIT: [string, string][] = [
  ['2', 'Save'],
  ['Esc', 'Cancel'],
  ['Tab', 'Next field'],
  ['Enter', 'New line (headers/body)'],
];

const IMPORT: [string, string][] = [
  ['2', 'Open in editor'],
  ['Esc', 'Cancel'],
];

const SEARCH: [string, string][] = [
  ['Enter', 'Keep'],
  ['Esc', 'Clear'],
  ['↑↓', 'Previous / next'],
];

const CONFIRM: [string, string][] = [
  ['Y', 'Yes'],
  ['N', 'No'],
];

/** Bottom key bar in the style of Norton/Midnight Commander. */
export const FKeyBar: React.FC<{ width: number; mode: Mode }> = ({ width, mode }) => {
  const keys = mode === 'edit' ? EDIT : mode === 'search' ? SEARCH : mode === 'import' ? IMPORT : mode === 'confirm' ? CONFIRM : mode === 'help' ? [['Any', 'Close help'] as [string, string]] : BROWSE;
  const slot = Math.max(6, Math.floor(width / keys.length));
  return (
    <Box width={width}>
      <Text wrap="truncate-end">
        {keys.map(([key, label]) => (
          <Text key={key}>
            <Text bold>{key}</Text>
            <Text backgroundColor="cyan" color="black">
              {label.padEnd(Math.max(label.length, slot - key.length - 1))}
            </Text>
            <Text> </Text>
          </Text>
        ))}
      </Text>
    </Box>
  );
};
