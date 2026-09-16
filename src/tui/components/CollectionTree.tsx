import React from 'react';
import { Box, Text } from 'ink';

interface CollectionTreeProps {
  isActive: boolean;
}

export const CollectionTree: React.FC<CollectionTreeProps> = ({ isActive }) => {
  return (
    <Box flexDirection="column">
      <Text dimColor={!isActive}>▸ auth/</Text>
      <Text dimColor={!isActive}>  ● login</Text>
      <Text dimColor={!isActive}>▸ users/</Text>
      <Text dimColor={!isActive}>  ○ list users</Text>
    </Box>
  );
};