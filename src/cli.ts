#!/usr/bin/env node

import { program } from 'commander';
import { createDebugFetch } from './debugFetch';
import chalk from 'chalk';

program
  .name('api-debugger')
  .description('Debug API requests with beautiful output')
  .version('0.1.0');

program
  .command('get <url>')
  .description('Make a GET request')
  .option('-H, --header <headers...>', 'Additional headers')
  .option('-d, --data <data>', 'Request body (JSON)')
  .option('-v, --verbose', 'Verbose output')
  .option('--no-redact', 'Disable redaction')
  .option('-o, --output <file>', 'Export to JSON file')
  .action(async (url, options) => {
    const debugFetch = createDebugFetch({
      verbose: options.verbose,
      redact: options.redact !== false,
      exportJson: options.output,
    });
    
    const headers: Record<string, string> = {};
    if (options.header) {
      for (const h of options.header) {
        const [key, ...values] = h.split(':');
        headers[key.trim()] = values.join(':').trim();
      }
    }
    
    try {
      await debugFetch(url, {
        method: 'GET',
        headers,
        body: options.data || undefined,
      });
    } catch (error) {
      console.error(chalk.red('Error:'), error);
      process.exit(1);
    }
  });

program
  .command('post <url>')
  .description('Make a POST request')
  .option('-H, --header <headers...>', 'Additional headers')
  .option('-d, --data <data>', 'Request body (JSON)')
  .option('-v, --verbose', 'Verbose output')
  .option('--no-redact', 'Disable redaction')
  .option('-o, --output <file>', 'Export to JSON file')
  .action(async (url, options) => {
    const debugFetch = createDebugFetch({
      verbose: options.verbose,
      redact: options.redact !== false,
      exportJson: options.output,
    });
    
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    if (options.header) {
      for (const h of options.header) {
        const [key, ...values] = h.split(':');
        headers[key.trim()] = values.join(':').trim();
      }
    }
    
    let body = options.data;
    if (body && typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        // keep as string
      }
    }
    
    try {
      await debugFetch(url, {
        method: 'POST',
        headers,
        body: options.data || undefined,
      });
    } catch (error) {
      console.error(chalk.red('Error:'), error);
      process.exit(1);
    }
  });

program.parse();