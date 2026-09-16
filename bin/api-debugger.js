#!/usr/bin/env node

/**
 * This is a wrapper for the CLI entry point.
 * The actual TypeScript code is compiled to dist/cli.js
 */

import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { existsSync } from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const cliPath = join(__dirname, '../dist/cli.js');

if (existsSync(cliPath)) {
  await import(cliPath);
} else {
  console.error(
    'Error: api-debugger is not built. Please run "npm run build" first.'
  );
  process.exit(1);
}