#!/usr/bin/env node

/**
 * This is a wrapper for the CLI entry point.
 * The actual TypeScript code is compiled to dist/cli.js
 */

import { existsSync } from 'fs';

// A file: URL, because import() rejects Windows paths such as C:\...
const cliPath = new URL('../dist/cli.js', import.meta.url);

if (existsSync(cliPath)) {
  await import(cliPath.href);
} else {
  console.error(
    'Error: api-debugger is not built. Please run "npm run build" first.'
  );
  process.exit(1);
}
