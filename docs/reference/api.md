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
  timeout?: number;       // abort after this many ms
  fetch?: typeof fetch;   // custom fetch implementation
  maxBodyBytes?: number;  // largest response body kept (default 10 MB)
  crossOriginRedirects?: 'follow' | 'stop';  // default 'follow'
  cookies?: CookieJar;          // keep cookies between requests
  sensitiveHeaders?: string[];  // more headers to drop on cross-origin redirects
}

interface FetchResult {
  data: LogData;
  error?: Error;
  rawBody?: Uint8Array;   // the exact bytes received
  tooLarge?: boolean;     // the body exceeded maxBodyBytes
}
```

Sends a request with `fetch` and returns a [`LogData`](./log-format) entry. **It never throws.** Network errors, timeouts and aborts come back as `error`, with `data.response.status` set to `0` and `data.error` set to the message. If the connection fails after the status arrived, you get the real status, the part of the body that was received, and an `error`.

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

Response bodies are decoded with the charset the server declares, then parsed as JSON when possible, otherwise kept as text. Integers too large for a JavaScript number are kept exactly (as `JSON.rawJSON` values, which `JSON.stringify` prints unchanged). Binary data becomes `"[BINARY - n bytes]"`; use `rawBody` for the bytes. A body larger than `maxBodyBytes` is not kept: it becomes `"[BODY TOO LARGE - over n bytes]"`. The result is **not** redacted. Use `redactLog` before showing or storing it.

Redirects are followed like `fetch` does, except that when one leads to another origin, every sensitive header (see [redaction](/guide/redaction)) is dropped, not only `Authorization` and `Cookie`. Pass `redirect: 'manual'` to get every 3xx response itself, or `crossOriginRedirects: 'stop'` to follow same-origin redirects only.

### CookieJar

```ts
const cookies = new CookieJar();
await executeRequest('https://api.example.com/login', { method: 'POST', cookies });
await executeRequest('https://api.example.com/me', { cookies }); // sends the session cookie
```

Keeps cookies in memory, following the browser rules for domain, path, `Secure` and expiry. `clear()` forgets them, `size` counts them, and `secrets()` returns the values worth masking with `redactValues`.

### TokenStore

```ts
const tokens = new TokenStore();
const token = await tokens.get({ url: 'https://auth.example.com/token', clientId, clientSecret, scope: 'read' });
```

Gets OAuth 2 tokens with the client credentials grant and keeps them in memory until shortly before they expire. Throws when it can't get one. `forget(request)` drops one token, `clear()` all of them.

### createTlsFetch

A `fetch` for the `fetch` option of `executeRequest` and `runRequests` that trusts more certificate authorities, or sends a client certificate to the hosts you name.

```ts
const tlsFetch = await createTlsFetch({
  ca: [await readFile('company.pem', 'utf8')],
  cert: await readFile('me.pem', 'utf8'),   // or pfx: a Buffer
  key: await readFile('me.key', 'utf8'),
  hosts: ['api.example.com'],
});
await executeRequest('https://api.example.com/me', { fetch: tlsFetch });
```

## Redaction

| Function | Description |
| --- | --- |
| `redactLog(log, extra?)` | Copy of a `LogData` with URL, headers, bodies and the error message masked |
| `redactHeaders(headers, extra?)` | Copy of a header map with sensitive headers masked |
| `redactBody(body, extra?)` | Deep copy of a body. Also handles JSON strings, form strings and plain text |
| `redactUrl(url, extra?)` | Masks sensitive query parameters and the password in `user:password@` |
| `redactSecretsInText(text)` | Masks values that look like well-known secrets (JWTs, `Bearer …`, API keys) |
| `redactValues(value, secrets)` | Masks the given secret values (also URL-encoded) anywhere in a value, whatever they're called |
| `isSensitiveHeader(name, extra?)` | `true` if a header would be masked |
| `isSensitiveField(name, extra?)` | `true` if a body field or query parameter would be masked |
| `containsRedacted(value)` | `true` if a value contains the `[REDACTED]` placeholder |
| `containsPlaceholder(value)` | `true` if a value contains any placeholder (`[REDACTED]`, `[TOO DEEP]`, `[BODY TOO LARGE - …]`, …), so it can't be re-sent as it is |
| `sanitizeForTerminal(text)` | Shows control characters as text (`\x1b…`) so the text is safe to print |

`extra` is a list of more names to mask, like the middleware's `redactFields`. The lists behind these are exported as `SENSITIVE_HEADERS`, `SENSITIVE_BODY_FIELDS`, `SENSITIVE_PARTS` and `SENSITIVE_SUFFIXES`, and the placeholder as `REDACTED`. See [Secret redaction](/guide/redaction) for the rules.

## Output

### formatLog

```ts
function formatLog(log: LogData, options?: { verbose?: boolean; redact?: boolean }): string;
```

Returns the coloured text the CLI prints. `redact` defaults to `true`. Control characters in the logged data are shown as text, so the output is safe to print.

### Logger

```ts
new Logger(verbose?: boolean, write?: (text: string) => void).log(log: LogData, redact?: boolean): void;
```

A small wrapper around `formatLog` that writes to `console.log`, or to your `write` function.

### report

```ts
function report(log: LogData, options: DebugOptions): Promise<void>;
```

What the middleware calls for each entry: redact (unless `redact: false`, adding `redactFields`), then send to `logger` or print, then append to `exportJson` (keeping the newest `exportMaxEntries`, default 1000). It never throws: an entry that can't be redacted is dropped with a message on stderr.

## Log files

| Function | Description |
| --- | --- |
| `exportToJson(log, file, maxEntries?)` | Append to a JSON array file. Creates folders, writes atomically and owner-only (`0600`), queues concurrent calls. With `maxEntries`, keeps only the newest |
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
| `loadEnvironment(dir, name?)` | Read `dir/environment.json` as a `Record<string, string>` (`{}` if missing). With a name, adds `dir/environments/<name>.json`, and throws if that's missing |
| `interpolate(text, vars, env?)` | Fill in <code v-pre>{{name}}</code> and <code v-pre>{{$env.NAME}}</code>. `env` defaults to `process.env` |
| `resolveRequest(request, vars, env?)` | `interpolate` applied to a `SavedRequest`'s URL, headers and body, with its `auth` added (for `form`, use `resolveForm`). Also returns `authSecrets`, the values to mask, and for `oauth2` a `tokenRequest` to pass to a `TokenStore` |
| `envNames(text)` | Names of the environment variables `interpolate` would read from `text` |
| `toCurl(request, { vars?, redact?, env? })` | A `SavedRequest` as a `curl` command for POSIX shells. Masks secrets unless `redact: false`. <code v-pre>{{$env.NAME}}</code> becomes `"$NAME"` unless `env: false` |
| `parseCurl(command)` | A `curl` command → `{ request, notes }`, where `notes` lists what was left out. Runs nothing and reads no files. Throws if it isn't a curl command with a URL |
| `listEnvironments(dir)` | Names of the environments in `dir/environments` |
| `parsePostman(text)` | A Postman export → `{ kind, name, auth, requests, variables, notes }`. Runs no scripts |
| `readOpenApi(root, base?)` | A parsed OpenAPI 3 or Swagger 2 description → `{ name, auth, requests, variables, notes }`. `base` names the variable for the server's address. `isOpenApi(root)` tells whether it is one |
| `runRequests(items, options?)` | Send `{ collection, request }` items in order and run their checks. Options: `vars`, `data` (rows of variables), `retry`, `retryDelay`, `allowEnv`, `allowUpload`, `cookies`, `bail`, `timeout`, `fetch`, `keepLogs`, `onResult`. `allowEnv` is a list of `'NAME@https://host'`, or `'NAME'` for any host. Throws `RunBlockedError` before sending anything that isn't allowed. The `log` in its results is not redacted |
| `parseDataRows(text)` | CSV or a JSON list → rows for `data` |
| `toJUnit(results, notRun?)` | The results of `runRequests` as a JUnit XML report |
| `toHar(logs)` | `LogData[]` → a HAR object. Mask them first with `redactLog` |
| `readHar(har)` | A parsed HAR file → `{ name, requests, variables, notes }`, with secrets replaced by variables. `isHar(root)` tells whether it is one |
| `diffLogs(before, after, { headers?, ignore? })` | What differs between two responses → `{ kind, path, before, after }[]`, at most 1000. `formatDiffEntry(entry)` makes a line of it |
| `runChecks(checks, log, vars?, secrets?)` | Run [checks](/guide/testing#checks) against a `LogData` → `{ check, ok, message }[]`. `secrets` are values to mask in the messages |
| `resolveForm(lines, vars, env?)` | Parse form lines and fill in their placeholders → `FormPart[]` |
| `buildFormData(parts)` | `FormPart[]` → a `FormData` to use as `body` |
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
