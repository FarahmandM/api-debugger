#!/usr/bin/env node
import React from 'react';
import { render } from 'ink';
import { program } from 'commander';
import { Layout } from './tui/Layout.js';
import { App } from './tui/App.js';
import { executeRequest } from './core/fetcher.js';
import chalk from 'chalk';

program
  .name('api-debugger')
  .description('Debug API requests in the terminal')
  .version('0.2.0');

// Subcommand: One-off GET request
  program
  .command('get <url>')
  .action(async (url) => {
    const { data, error } = await executeRequest(url, { method: 'GET' });
    if (error) return console.error(chalk.red(error.message));
    // Print simple chalk output for one-off mode
    console.log(chalk.cyan(`${data.request.method} ${data.request.url}`));
    console.log(chalk.green(`← ${data.response.status} (${data.duration}ms)`));
  });

// Default action: Launch the TUI
program.action(() => {
  // Clear screen and hide cursor before launching Ink
  process.stdout.write('\x1b[2J\x1b[3J\x1b[H\x1b[?25l');
  
  render(<App><Layout /></App>);
});

program.parse();