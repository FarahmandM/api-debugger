#!/usr/bin/env node

/**
 * This is a wrapper for the CLI entry point.
 * The actual TypeScript code is compiled to dist/cli.js
 */

const path = require('path');
const fs = require('fs');

const cliPath = path.join(__dirname, '../dist/cli.js');

if (fs.existsSync(cliPath)) {
  require(cliPath);
} else {
  // run directly for dev
  const srcPath = path.join(__dirname, '../src/cli.ts');
  
  if (fs.existsSync(srcPath) && process.env.NODE_ENV === 'development') {
    try {
      require('ts-node').register({
        transpileOnly: true,
        compilerOptions: {
          module: 'commonjs',
          target: 'es2020',
        },
      });
      require('../src/cli');
    } catch (error) {
      console.error(
        'Error: Could not run api-debugger from source. Please run "npm run build" first.'
      );
      console.error('Or install ts-node for development: npm install -D ts-node');
      process.exit(1);
    }
  } else {
    console.error(
      'Error: api-debugger is not built. Please run "npm run build" first.'
    );
    console.error(
      'If you are using the package from npm, please reinstall it.'
    );
    process.exit(1);
  }
}