import React from 'react';
import { Box, Text, useInput } from 'ink';
import { useAppStore } from '../store/useAppStore.js';
import { CollectionTree } from './components/CollectionTree.js';
import { Inspector } from './components/Inspector.js';
import { FKeyBar } from './components/FKeyBar.js';

export const Layout: React.FC = () => {
  const { focusPane, setFocus } = useAppStore();

  // Global keyboard navigation to switch panes
  useInput((input: string, key: { tab?: boolean; return?: boolean }) => {
    if (key.tab) {
      setFocus(focusPane === 'left' ? 'right' : 'left');
    }
    if (input === 'q') process.exit();
  });

  const leftBorderColor = focusPane === 'left' ? 'cyan' : 'gray';
  const rightBorderColor = focusPane === 'right' ? 'cyan' : 'gray';

  return (
    <Box flexDirection="column" width="100%" height="100%">
      {/* Top Menu Bar */}
      <Box borderStyle="single" borderColor="blue">
        <Text bold color="white"> API Debugger </Text>
        <Text dimColor> | File  Request  Collection  View  Help</Text>
      </Box>

      {/* Main Two-Pane Area */}
      <Box flexGrow={1}>
        {/* Left Pane: 30% width */}
        <Box width="30%" borderStyle="single" borderColor={leftBorderColor} flexDirection="column">
          <Text bold color={leftBorderColor}> Collections </Text>
          <CollectionTree isActive={focusPane === 'left'} />
        </Box>

        {/* Right Pane: 70% width */}
        <Box flexGrow={1} borderStyle="single" borderColor={rightBorderColor} flexDirection="column">
          <Text bold color={rightBorderColor}> Inspector </Text>
          <Inspector isActive={focusPane === 'right'} />
        </Box>
      </Box>

      {/* Bottom F-Key Bar */}
      <FKeyBar />
    </Box>
  );
};