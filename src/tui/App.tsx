import React from 'react';
import { Box } from 'ink';

interface AppProps {
  children: React.ReactNode;
}

export const App: React.FC<AppProps> = ({ children }) => {
  return (
    <Box width="100%" height="100%" flexDirection="column">
      {children}
    </Box>
  );
};