# API Debugger

> The Midnight Commander of API debugging: a Norton Commander-style TUI, a curl-like CLI and drop-in Express/Fastify/Axios middleware, with automatic secret redaction.

[![npm version](https://badge.fury.io/js/api-debugger.svg)](https://badge.fury.io/js/api-debugger)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-blue.svg)](https://www.typescriptlang.org/)
[![Docs](https://img.shields.io/badge/docs-api--debugger.js.org-0f766e.svg)](https://api-debugger.js.org)

📖 **Documentation: [api-debugger.js.org](https://api-debugger.js.org)**

```
 API Debugger  │  .api-debugger  │  secrets masked
╔ Collections ══════════════╗┌ Inspector ─────────────────────────────────────┐
║▾ JSONPlaceholder (3)      ║│POST {{base}}/posts                             │
║  GET    List posts        ║│ Request  Response  Headers                     │
║  GET    Get post 1        ║│────────────────────────────────────────────────│
║  POST   Create post       ║│201 Created                                     │
║▾ History (2)              ║│412ms · 12/13/2026, 5:30:40 PM                  │
║  201 POST   /posts        ║│{ "title": "Hello", "id": 101, ... }            │
╚═══════════════════════════╝└────────────────────────────────────────────────┘
1Help  2Send  3View  4Edit  7New  8Del  9Redact  10Quit
```

## Features

- 🎨 **Norton Commander-style TUI**: a keyboard-driven, two-pane terminal UI built with Ink. F-keys work as you'd expect, and digits 1–0 stand in for terminals that swallow them.
- 🔒 **Automatic redaction**: passwords, tokens, API keys, cookies and secret query parameters are masked in headers, bodies (JSON, form-encoded, nested) and URLs before they reach your screen or disk.
- ⚡ **Hybrid CLI**: open the TUI for exploring, or fire one-off requests like `curl`, with `--raw` output for piping and `--fail` exit codes for scripts.
- 🕐 **Timings**: every exchange records its duration and timestamp.
- 🔌 **Framework middleware**: drop-in integrations for Express, Fastify and Axios.
- 📦 **Local-first**: no cloud, no accounts, no tracking. Collections are plain JSON files you can commit.
- 🧩 **Variables**: `{{name}}` placeholders from `environment.json` and `{{$env.NAME}}` from your shell.
- 🧪 **API tests**: folders, environments, authorization, cookies and checks, run in CI with one command. Import OpenAPI, Postman and cURL.
- 🎯 **Works anywhere**: containers, SSH sessions and CI.

Requires Node.js 22.12 or newer.

**Full guide → [Getting started](https://api-debugger.js.org/guide/getting-started)**

## Installation

```bash
npm install -g api-debugger
```

Or run it without installing:

```bash
npx api-debugger
```

## 1. Interactive TUI

Run without arguments to open the full-screen UI. It keeps your data in `~/.api-debugger/`. If the current folder has its own `.api-debugger/`, it uses that one: run `mkdir .api-debugger` in a project to keep its collections there. Use `--dir` to point elsewhere.

```bash
api-debugger
```

```bash
api-debugger --dir examples/.api-debugger
```

| Key | Action |
| --- | --- |
| `Tab` | Switch between the Collections tree and the Inspector |
| `↑ ↓` / `j k`, `PgUp PgDn Home End` | Move the cursor (left pane) or scroll (right pane) |
| `Enter` / `→` | Expand or collapse a folder, open a request, cycle Inspector tabs |
| `←` | Collapse, jump to the parent, or go back to the tree |
| `/` or `Ctrl+F` | Search: filters the tree, or finds text in the Inspector (`n` / `N` next and previous match, `Esc` clears) |
| `F1` / `?` | Help |
| `F2` / `s` | Send the selected request, or re-send a history entry |
| `F3` / `v` | Cycle Inspector tabs: Request → Response → Headers |
| `F4` / `e` | Edit the request (on a history entry: save it to a collection) |
| `F5` / `c` | Copy the request as a cURL command (secrets masked unless `F9` shows them) |
| `F6` / `i` | Import a cURL command, e.g. from your browser's dev tools |
| `F7` / `n` | New request |
| `F8` / `d` / `Del` | Delete a request, collection or history entry (asks first) |
| `F9` / `r` | Show or mask secrets |
| `E` | Switch environment (`environments/*.json`) |
| `K` | Clear cookies and OAuth tokens |
| `q` / `F10` / `Ctrl+C` | Quit |

In the editor, `Tab` / `Shift+Tab` (or `↑ ↓`) move between fields, `Enter` adds a line in the Headers and Body fields, `←/→` on the Method field cycles through common methods, `F2` / `Ctrl+S` saves and `Esc` cancels. Typing a new collection name creates that collection.

Secrets are sent as you typed them but are masked on screen and in `history.json` (always, even while `F9` shows them). Because of that, a history entry with masked values can't be replayed blindly: press `F4` to save it to a collection and fill the secrets back in. Before sending a request that uses `{{$env.NAME}}`, the TUI asks whether to send those variables to that host. Files it writes are readable by your user only.

### Data directory

```
.api-debugger/
├── collections/
│   └── my-api.json      # one file per collection: { "name": ..., "requests": [...] }
├── environment.json     # { "base": "https://api.example.com" }  →  {{base}}
└── history.json         # last 200 exchanges sent from the TUI (redacted)
```

⚠️ Collections are saved exactly as you type them, **not redacted**: a token typed into a request is stored in plain text (readable by your user only). Use `{{$env.NAME}}` for secrets; the TUI warns when you save a literal one.

Collections are meant to be committed. You'll usually want `history.json` in your `.gitignore`, along with `environment.json` if it holds anything private. Use `{{$env.API_TOKEN}}` to read secrets from the shell instead of writing them to disk.

A saved request looks like this:

```json
{
  "name": "My API",
  "requests": [
    {
      "id": "a1b2c3d4",
      "name": "Create user",
      "method": "POST",
      "url": "{{base}}/users",
      "headers": { "Content-Type": "application/json", "Authorization": "Bearer {{$env.API_TOKEN}}" },
      "body": "{ \"name\": \"Ada\" }"
    }
  ]
}
```

**Full guides → [Interactive TUI](https://api-debugger.js.org/guide/tui) · [Collections & variables](https://api-debugger.js.org/guide/collections)**

## 2. One-off CLI commands

```bash
# Simple GET (http:// is assumed when no scheme is given)
api-debugger get https://api.github.com/users/octocat

# POST with headers and a JSON body (content-type is set automatically)
api-debugger post https://api.example.com/login \
  -H "x-api-key: secret-key" \
  -d '{"email":"user@example.com","password":"secret123"}' \
  -v
```

Subcommands: `get`, `post`, `put`, `patch`, `delete`, `head`, `options`, plus `request <METHOD> <url>` for any other method.

| Option | Description |
| --- | --- |
| `-H, --header "Name: value"` | Add a header (repeatable) |
| `-d, --data <body>` | Request body; `@file` reads a file, `@-` reads stdin |
| `-F, --form <field>` | Form field `name=value`, or `name=@file` to upload a file (repeatable) |
| `-e, --env <name>` | Use the variables in `environments/<name>.json` |
| `-v, --verbose` | Show request and response headers and bodies |
| `-o, --output <file>` | Append the exchange (redacted) to a JSON log file |
| `--no-redact` | Show secrets instead of masking them |
| `-t, --timeout <ms>` | Abort after this many milliseconds |
| `--raw` | Print only the response body, for piping into `jq` and friends |
| `--fail` | Exit with code 22 for HTTP status ≥ 400 |
| `--max-body <bytes>` | Largest response body to read (default 10 MB) |
| `--cacert`, `--cert`, `--key`, `--cert-host` | [Company and client certificates](https://api-debugger.js.org/guide/cli#certificates) |
| `--dir <path>` | Where to read `environment.json` from (default: `.api-debugger` in the current folder if it exists, otherwise `~/.api-debugger`) |

### Run a collection as a test

```bash
api-debugger run users-api --env staging --allow-env API_TOKEN@staging.example.com
api-debugger run users-api --data users.csv --junit report.xml   # once per row, with a CI report
api-debugger diff before.json after.json            # compare the responses of two runs (-o)
api-debugger import openapi.yaml                   # or a Postman collection, or a browser's HAR file
```

Saved requests can have `checks` (`"status == 200"`, `"json.items.length > 0"`) and `save` response values for the next request (`"token": "json.access_token"`), or `retry` until they pass (`"10 every 2s"`). `run` exits with `1` when something fails, and sends no environment variable or file you haven't allowed. **Full guide → [Run & test](https://api-debugger.js.org/guide/testing)**

Exit codes: `0` success, `1` network or usage error, `22` HTTP error with `--fail`.

See [`examples/cli-usage.sh`](examples/cli-usage.sh) for more.

**Full guide → [Command line](https://api-debugger.js.org/guide/cli)**

## 3. Middleware

All integrations accept these options:

| Option | Default | Description |
| --- | --- | --- |
| `redact` | `true` | Mask secrets before logging/exporting |
| `redactFields` | `[]` | More names to mask, e.g. `['customerRef']` |
| `verbose` | `false` | Print headers and bodies, not just the status line |
| `exportJson` | none | Append every exchange to this JSON file (owner-only) |
| `exportMaxEntries` | `1000` | Newest entries kept in the `exportJson` file |
| `logger` | console | `(log: LogData) => void`; receives the redacted log |

Express and Fastify also accept `logErrorsOnly`, `excludePaths` (e.g. `['/health']`, which also matches `/health/live` but not `/healthy`), `logRequestBody`, `logResponseBody` and `maxBodySize` (bytes, default 10 KB). Fastify also accepts `transformLog(log)`, which runs before redaction. ⚠️ It receives **unredacted** data (real tokens, cookies and bodies): use it to reshape the entry, not to send it anywhere. Your `logger` gets the redacted entry.

### Express

Register it after your body parser so request bodies are captured.

```typescript
import express from 'express';
import { expressDebugger } from 'api-debugger/middleware/express';

const app = express();
app.use(express.json());
app.use(expressDebugger({ verbose: true, excludePaths: ['/health'] }));

app.listen(3000);
```

### Fastify

The plugin applies to the whole app, nested plugins included.

```typescript
import fastify from 'fastify';
import { fastifyDebugger } from 'api-debugger/middleware/fastify';

const app = fastify();
await app.register(fastifyDebugger, { verbose: true, logErrorsOnly: false });
```

### Axios

Logs successful responses, HTTP errors and network failures.

```typescript
import axios from 'axios';
import { createDebugAxios } from 'api-debugger/middleware/axios';

const api = createDebugAxios(axios.create({ baseURL: 'https://api.example.com' }), { verbose: true });
```

**Full guides → [Middleware overview](https://api-debugger.js.org/middleware/) · [Express](https://api-debugger.js.org/middleware/express) · [Fastify](https://api-debugger.js.org/middleware/fastify) · [Axios](https://api-debugger.js.org/middleware/axios) · [Secret redaction](https://api-debugger.js.org/guide/redaction)**

## 4. Library API

```typescript
import { executeRequest, redactLog, formatLog, exportToJson } from 'api-debugger';

const { data, error } = await executeRequest('https://api.example.com/users', {
  method: 'GET',
  headers: { Authorization: 'Bearer …' },
  timeout: 5000,
});

console.log(formatLog(data, { verbose: true })); // redacted by default
await exportToJson(redactLog(data), 'logs/requests.json');
```

`executeRequest` never throws; failures come back as `error` and a response status of `0`. Also exported: `redactHeaders`, `redactBody`, `redactUrl`, `CollectionStore`, `loadEnvironment`, `interpolate`, `loadHistory` and the `LogData`, `Collection` and `SavedRequest` types.

**Full reference → [Library API](https://api-debugger.js.org/reference/api) · [Log format](https://api-debugger.js.org/reference/log-format)**

## Architecture

- **`src/core/`**: pure TypeScript with no UI dependencies. Fetcher, redactor, logger, history, collections and environment.
- **`src/tui/`**: the Terminal UI, built with **Ink** (React for the CLI). Key parsing lives in `keys.ts`.
- **`src/store/`**: application state in **Zustand**, injected through React context so it can be tested.
- **`src/middleware/`**: Express, Fastify and Axios adapters, sharing one reporting pipeline.
- **`src/cli.tsx`** and **`src/commands.ts`**: command-line parsing and the one-off request commands.

## Development

```bash
npm install
```

```bash
npm run build      # compile to dist/
```

```bash
npm test           # build, then run the node:test suite
```

```bash
npm start          # launch the TUI from the build
```

The documentation site lives in [`docs/`](docs) (VitePress) and is deployed to GitHub Pages by [`.github/workflows/docs.yml`](.github/workflows/docs.yml) on every push to `master` that touches it.

```bash
npm --prefix docs install
```

```bash
npm run docs:dev           # local preview with hot reload
```

```bash
npm run docs:screenshots   # re-render docs/public/tui-*.svg from the real TUI
```

`docs/package.json` overrides VitePress's Vite 5 with Vite 6, which fixes the dev-server advisories (GHSA-67mh-4wv8-2f99 and others) that VitePress 1.6.4 can't pick up on its own. Remove the `overrides` entry once a stable VitePress release ships with a fixed Vite.

### Releasing

Publishing is automated by [`.github/workflows/publish.yml`](.github/workflows/publish.yml). To release:

1. Bump the version: `npm version patch` (or `minor` / `major`), then push the commit and tag with `git push --follow-tags`.
2. On GitHub, create a release from that tag (e.g. `v2.0.1`). The tag must match the version in `package.json`.

The workflow then tests the package and publishes it to npm with provenance. Pre-releases are published under the `next` dist-tag. It uses npm [trusted publishing](https://docs.npmjs.com/trusted-publishers), so no npm token is stored on GitHub: on npmjs.com, the package's Settings → Trusted Publisher must list GitHub Actions with owner `FarahmandM`, repository `api-debugger`, workflow `publish.yml` and environment `npm` (the job runs in the GitHub environment of the same name).

## License

MIT © Farahmand Moslemi

API Debugger is provided "as is", without warranty of any kind. Secret redaction is best effort and works by field and header name, so review logs before sharing them. See [License & disclaimer](https://api-debugger.js.org/legal) for details and the privacy note.
