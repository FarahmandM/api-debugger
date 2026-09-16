import React from 'react';
import { Box, Text } from 'ink';

interface InspectorProps {
  isActive: boolean;
}

export const Inspector: React.FC<InspectorProps> = ({ isActive }) => {
  return (
    <Box flexDirection="column">
      <Text dimColor={!isActive}>Select a request from the left pane...</Text>
    </Box>
  );
};