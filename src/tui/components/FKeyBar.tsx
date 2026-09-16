// src/tui/components/FKeyBar.tsx
import React from 'react';
import { Box, Text } from 'ink';

export const FKeyBar: React.FC = () => {
  return (
    <Box borderStyle="single" borderColor="gray">
      <Text>
        <Text bold color="cyan">1</Text><Text>Help </Text>
        <Text bold color="cyan">2</Text><Text>Send </Text>
        <Text bold color="cyan">3</Text><Text>View </Text>
        <Text bold color="cyan">4</Text><Text>Edit </Text>
        <Text bold color="cyan">7</Text><Text>New </Text>
        <Text bold color="cyan">8</Text><Text>Del </Text>
        <Text bold color="cyan">9</Text><Text>Menu </Text>
        <Text bold color="cyan">10</Text><Text>Quit</Text>
      </Text>
    </Box>
  );
};