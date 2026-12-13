# Library API

Everything below is exported from the package root:

```ts
import { executeRequest, redactLog, formatLog /* … */ } from 'api-debugger';
```

The package is ESM-only and ships TypeScript types.

## Requests

### executeRequest

```ts
function executeRequest(input: string | URL | Request, init?: ExecuteOptions): Promise<FetchResult>;

interface ExecuteOptions extends RequestInit {
  timeout?: number;      // abort after this many ms
  fetch?: typeof fetch;  // custom fetch implementation
}

interface FetchResult {
  data: LogData;
  error?: Error;
}
```

Sends a request with `fetch` and returns a [`LogData`](./log-format) entry. **It never throws.** Network errors, timeouts and aborts come back as `error`, with `data.response.status` set to `0` and `data.error` set to the message.

```ts
const { data, error } = await executeRequest('https://api.example.com/users', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'Ada' }),
  timeout: 5000,
});

if (error) console.error('failed:', error.message);
else console.log(data.response.status, data.response.body);
```

Response bodies are parsed as JSON when possible, otherwise kept as text. The result is **not** redacted. Use `redactLog` before showing or storing it.

## Redaction

| Function | Description |
| --- | --- |
| `redactLog(log)` | Copy of a `LogData` with URL, headers and bodies masked |
| `redactHeaders(headers)` | Copy of a header map with sensitive headers masked |
| `redactBody(body)` | Deep copy of a body. Also handles JSON strings and form strings |
| `redactUrl(url)` | Masks sensitive query parameters |
| `isSensitiveHeader(name)` | `true` if a header would be masked |
| `isSensitiveField(name)` | `true` if a body field or query parameter would be masked |
| `containsRedacted(value)` | `true` if a value contains the `[REDACTED]` placeholder |

The lists behind these are exported as `SENSITIVE_HEADERS`, `SENSITIVE_BODY_FIELDS` and `SENSITIVE_SUFFIXES`, and the placeholder as `REDACTED`. See [Secret redaction](/guide/redaction) for the rules.

## Output

### formatLog

```ts
function formatLog(log: LogData, options?: { verbose?: boolean; redact?: boolean }): string;
```

Returns the coloured text the CLI prints. `redact` defaults to `true`.

### Logger

```ts
new Logger(verbose?: boolean, write?: (text: string) => void).log(log: LogData, redact?: boolean): void;
```

A small wrapper around `formatLog` that writes to `console.log`, or to your `write` function.

### report

```ts
function report(log: LogData, options: DebugOptions): Promise<void>;
```

What the middleware calls for each entry: redact (unless `redact: false`), then send to `logger` or print, then append to `exportJson`. It never throws.

## Log files

| Function | Description |
| --- | --- |
| `exportToJson(log, file, maxEntries?)` | Append to a JSON array file. Creates folders, writes atomically, queues concurrent calls. With `maxEntries`, keeps only the newest |
| `loadHistory(file)` | Read such a file. A missing or invalid file returns `[]` |
| `saveHistory(logs, file)` | Overwrite the file |

## Collections & variables

```ts
const store = new CollectionStore('.api-debugger');
const collections = await store.list();           // Collection[]
const created = await store.create('Users API');  // id: 'users-api'
await store.save({ ...created, requests: [/* SavedRequest */] });
await store.remove('users-api');
```

| Function | Description |
| --- | --- |
| `loadEnvironment(dir)` | Read `dir/environment.json` as a `Record<string, string>` (`{}` if missing) |
| `interpolate(text, vars, env?)` | Fill in <code v-pre>{{name}}</code> and <code v-pre>{{$env.NAME}}</code>. `env` defaults to `process.env` |
| `resolveRequest(request, vars, env?)` | `interpolate` applied to a `SavedRequest`'s URL, headers and body |
| `slugify(name)` | The file-safe id used for collection files |
| `DEFAULT_DATA_DIR` | `'.api-debugger'` |

## Helpers

| Function | Description |
| --- | --- |
| `normalizeHeaders(headers)` | `Headers`, Node or axios headers, or tuples → `Record<string, string>` |
| `parseHeaderLines(lines)` | `['Name: value', …]` → header map. Throws on lines without a colon |
| `formatHeaderLines(headers)` | Header map → `['Name: value', …]` |
| `getStatusText(status)` | `404` → `'Not Found'`. `0` → `'Network Error'` |

## Types

`LogData`, `LogRequest`, `LogResponse`, `DebugOptions`, `Collection`, `SavedRequest`, `HttpMethod`, `FetchLike`, `ExecuteOptions` and `FetchResult`. See [Log format](./log-format).
