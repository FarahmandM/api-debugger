import React from 'react';
import { readFileSync } from 'node:fs';
import { render } from 'ink';
import { Command } from 'commander';
import { App } from './tui/App.js';
import { createAppStore } from './store/useAppStore.js';
import { RunCommandOptions, runCollectionCommand, runDiffCommand, runExportCommand, runImportCommand, runRequestCommand, RequestCommandOptions } from './commands.js';
import { findDataDir } from './core/collections.js';
import { HTTP_METHODS } from './core/types.js';
import { loadTlsFetch, TlsFiles } from './core/tls.js';

function readVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const DIR_DEFAULT = '(default: .api-debugger in this folder if it exists, otherwise ~/.api-debugger)';

const collect = (value: string, previous: string[] = []) => [...previous, value];

function addTlsOptions(cmd: Command): Command {
  return cmd
    .option('--cacert <file>', 'also trust this certificate authority (PEM, repeatable)', collect, [])
    .option('--cert <file>', 'client certificate (PEM, .p12 or .pfx)')
    .option('--key <file>', "the client certificate's key (PEM), unless --cert holds it")
    .option('--cert-host <host>', 'host that may get the client certificate (comma-separated, repeatable)', collect, []);
}

function addRequestOptions(cmd: Command): Command {
  return addTlsOptions(cmd)
    .option('-H, --header <header>', 'request header "Name: value" (repeatable)', collect, [])
    .option('-d, --data <body>', 'request body; @file reads a file, @- reads stdin')
    .option('-F, --form <field>', 'form field "name=value", or "name=@file" to upload a file (repeatable)', collect, [])
    .option('-v, --verbose', 'show request/response headers and bodies')
    .option('-o, --output <file>', 'append the exchange to a JSON log file, or to a HAR file if it ends with .har')
    .option('--no-redact', 'show secrets instead of masking them')
    .option('-t, --timeout <ms>', 'abort after this many milliseconds')
    .option('--raw', 'print only the response body (for piping)')
    .option('--fail', 'exit with code 22 when the status is 400 or above')
    .option('--max-body <bytes>', 'largest response body to read (default: 10 MB)')
    .option('-e, --env <name>', 'environment to use, from environments/<name>.json')
    .option('--dir <path>', `data directory with environment.json ${DIR_DEFAULT}`);
}

async function run(method: string, url: string, opts: RequestCommandOptions) {
  process.exitCode = await runRequestCommand(method, url, opts);
}

const program = new Command();

addTlsOptions(program)
  .enablePositionalOptions()
  .name('api-debugger')
  .description('Debug HTTP APIs from the terminal. Run without a command to open the interactive TUI.')
  .version(readVersion())
  .option('--dir <path>', `data directory for collections, history and environment ${DIR_DEFAULT}`)
  .option('--no-redact', 'show secrets in the TUI by default')
  .option('-e, --env <name>', 'environment to start with, from environments/<name>.json')
  .option('--no-cookies', 'do not keep cookies between requests')
  .action(async (opts: { dir?: string; redact: boolean; cookies: boolean; env?: string } & TlsFiles) => {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      console.error('The interactive TUI needs a terminal. Use a subcommand instead, e.g. `api-debugger get <url>`.\n');
      program.outputHelp();
      process.exitCode = 1;
      return;
    }

    let store: ReturnType<typeof createAppStore>;
    try {
      const fetch = await loadTlsFetch(opts);
      store = createAppStore({ dataDir: opts.dir ?? findDataDir(), redact: opts.redact, environment: opts.env, cookies: opts.cookies, fetch });
      await store.getState().load();
    } catch (err) {
      console.error(`error: ${(err as Error).message}`);
      process.exitCode = 1;
      return;
    }

    // Alternate screen buffer, hidden cursor; restored on exit.
    process.stdout.write('\x1b[?1049h\x1b[2J\x1b[H\x1b[?25l');
    const restore = () => process.stdout.write('\x1b[?25h\x1b[?1049l');
    process.once('exit', restore);

    const app = render(<App store={store} />, { exitOnCtrlC: true });
    await app.waitUntilExit();
    store.getState().cancelSend(); // a pending request would keep the process alive
    restore();
  });

for (const method of HTTP_METHODS) {
  addRequestOptions(
    program
      .command(`${method.toLowerCase()} <url>`)
      .description(`send a ${method} request`)
  ).action((url: string, opts: RequestCommandOptions) => run(method, url, opts));
}

addRequestOptions(
  program.command('request <method> <url>').description('send a request with any method')
).action((method: string, url: string, opts: RequestCommandOptions) => run(method, url, opts));

addTlsOptions(program.command('run <target>'))
  .description('send the saved requests of a collection (or one folder or request, as collection/name) and run their checks')
  .option('-e, --env <name>', 'environment to use, from environments/<name>.json')
  .option('--allow-env <names>', 'environment variables the requests may send, as NAME@host or NAME for any host (comma-separated, repeatable)', collect, [])
  .option('--allow-upload', 'let the requests upload files from the current folder')
  .option('--no-cookies', 'do not keep cookies between the requests')
  .option('--data <file>', 'run once per row of a CSV or JSON file, with its columns as {{variables}}')
  .option('--retry <times>', 'send again when the server is unreachable or overloaded (not POST and PATCH)')
  .option('--junit <file>', 'write a JUnit XML report')
  .option('--bail', 'stop after the first failure')
  .option('-t, --timeout <ms>', 'abort each request after this many milliseconds (default: 30000)')
  .option('-o, --output <file>', 'append the exchanges to a JSON log file, or to a HAR file if it ends with .har')
  .option('--no-redact', 'write secrets to the log file instead of masking them')
  .option('--dir <path>', `data directory ${DIR_DEFAULT}`)
  .action(async (target: string, opts: RunCommandOptions) => {
    process.exitCode = await runCollectionCommand(target, opts);
  });

program
  .command('import <file>')
  .description('import an OpenAPI description, a HAR file, or a Postman collection or environment (- reads stdin)')
  .option('--dir <path>', `data directory ${DIR_DEFAULT}`)
  .action(async (file: string, opts: { dir?: string }) => {
    process.exitCode = await runImportCommand(file, opts);
  });

program
  .command('diff <before> <after>')
  .description('compare the responses in two JSON log files, as written by -o')
  .option('--headers', 'compare response headers too')
  .option('--ignore <path>', 'leave this out, e.g. json.items[*].id or header.etag (repeatable)', collect, [])
  .option('--no-redact', 'compare and show secrets instead of masking them')
  .action(async (before: string, after: string, opts: { headers?: boolean; ignore: string[]; redact: boolean }) => {
    process.exitCode = await runDiffCommand(before, after, opts);
  });

program
  .command('export <file>')
  .description('write the history, or a JSON log file, as a HAR file for browsers and other tools')
  .option('--from <file>', "JSON log file to read (default: the TUI's history)")
  .option('--no-redact', "don't mask secrets that the log file holds")
  .option('--dir <path>', `data directory ${DIR_DEFAULT}`)
  .action(async (file: string, opts: { from?: string; dir?: string; redact?: boolean }) => {
    process.exitCode = await runExportCommand(file, opts);
  });

// `api-debugger get ... --raw | head` closes the pipe early; that isn't an error.
process.stdout.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EPIPE') process.exit(0);
  throw err;
});

await program.parseAsync();
