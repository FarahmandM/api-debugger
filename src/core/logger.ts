import chalk from 'chalk';
import { LogData } from './types.js';
import { redactLog } from './redactor.js';
import { formatBody } from './body.js';

export interface FormatOptions {
  verbose?: boolean;
  redact?: boolean;
}

function statusColor(status: number) {
  if (status === 0 || status >= 500) return chalk.red;
  if (status >= 400) return chalk.yellow;
  if (status >= 300) return chalk.blue;
  return chalk.green;
}

/** Renders a log entry as coloured, human-readable text. */
export function formatLog(input: LogData, { verbose = false, redact = true }: FormatOptions = {}): string {
  const data = redact ? redactLog(input) : input;
  const { request, response, duration } = data;
  const lines: string[] = [];

  lines.push(chalk.cyan.bold(`${request.method} ${request.url}`));

  if (verbose) {
    const reqHeaders = Object.entries(request.headers);
    if (reqHeaders.length) {
      lines.push(chalk.gray('→ Headers:'));
      for (const [key, value] of reqHeaders) lines.push(chalk.gray(`  ${key}: ${value}`));
    }
    if (request.body !== undefined) {
      lines.push(chalk.gray('→ Body:'));
      lines.push(chalk.gray(formatBody(request.body)));
    }
    lines.push('');
  }

  if (data.error) {
    lines.push(chalk.red(`✖ ${data.error}`));
  } else {
    lines.push(statusColor(response.status)(`← ${response.status} ${response.statusText}`));
    if (verbose) {
      const resHeaders = Object.entries(response.headers);
      if (resHeaders.length) {
        lines.push(chalk.gray('← Headers:'));
        for (const [key, value] of resHeaders) lines.push(chalk.gray(`  ${key}: ${value}`));
      }
      if (response.body !== undefined) {
        lines.push(chalk.gray('← Body:'));
        lines.push(formatBody(response.body));
      }
    }
  }

  lines.push(chalk.yellow(`Duration: ${duration}ms`));
  return lines.join('\n');
}

export class Logger {
  private verbose: boolean;
  private write: (text: string) => void;

  constructor(verbose = false, write: (text: string) => void = (t) => console.log(t)) {
    this.verbose = verbose;
    this.write = write;
  }

  log(data: LogData, redact = true): void {
    this.write(formatLog(data, { verbose: this.verbose, redact }) + '\n');
  }
}
