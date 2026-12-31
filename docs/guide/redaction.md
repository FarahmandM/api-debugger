# Secret redaction

API Debugger masks secrets **before** they are printed, shown in the TUI or written to a log file. Masked values are replaced with `[REDACTED]`. Requests themselves are never changed: the server always receives the real values.

Redaction is on by default everywhere:

| Where | Switch it off with |
| --- | --- |
| CLI | `--no-redact` |
| TUI | <kbd>F9</kbd> while running, or start with `api-debugger --no-redact` (screen only: `history.json` is always redacted) |
| Middleware | `redact: false` |
| Library | Don't call `redactLog`. `executeRequest` returns raw data |

## What is masked

Names are compared without case and without `-`, `_` or spaces, so `X-Api-Key`, `x_api_key`, `xApiKey` and `XAPIKEY` are all the same name.

### Headers

`authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `x-api-key`, `api-key`, `x-auth-token`, `auth-token`, `access-token`, `refresh-token`, `id-token`, `x-csrf-token`, `csrf-token`, `x-xsrf-token`, `xsrf-token`, `x-amz-security-token`, `x-session-token`, `session-token`, `x-functions-key`, plus any header matching the name patterns below.

### Body fields and query parameters

`password`, `passwd`, `pwd`, `secret`, `token`, `api_key`, `apikey`, `access_token`, `refresh_token`, `id_token`, `auth`, `authorization`, `cookie`, `credit_card`, `card_number`, `cvv`, `ssn`, `private_key`, `client_secret`, `sessionid`, `credentials`, `jwt`, `cvc`, `otp`, `sig`.

### Name patterns

Any header, field or query parameter whose name

- **contains** `password`, `passwd`, `secret`, `apikey`, `privatekey` or `credential` anywhere (e.g. `db_password`, `password_confirmation`, `secretCredential`, `stripeApiKeyLive`), or
- **ends with** `token`, `creditcard`, `cardnumber`, `accesskey`, `secretkey`, `subscriptionkey` or `signature` (e.g. `csrfToken`, `Ocp-Apim-Subscription-Key`, `X-Amz-Signature`).

`token` is only matched at the end, which keeps ordinary fields visible: `max_tokens`, `token_type`, `tokens_used`, `author` and `authority` are **not** masked.

### Values that look like secrets

Some secrets are recognisable by their format, so they are masked wherever they appear, whatever the field is called, even in plain text such as `Your API key is sk_live_…` or an error message:

- JSON Web Tokens (`eyJ….eyJ….…`)
- `Bearer …` and `Basic …` credentials (the word stays, the value is masked)
- Passwords in URLs (`https://user:password@host`), and the user name when the password is empty or a single character, because some APIs take a key there
- PEM private keys (`-----BEGIN … PRIVATE KEY-----`)
- GitHub (`ghp_…`, `github_pat_…`), npm (`npm_…`), Stripe (`sk_live_…`, `rk_test_…`), Slack (`xoxb-…`), AWS (`AKIA…`), Google (`AIza…`) and OpenAI/Anthropic-style (`sk-…`) keys

### Your own names

The middleware's `redactFields` option adds names to mask, matched the same way as the built-in ones:

```ts
app.use(expressDebugger({ redactFields: ['customerRef', 'X-Internal-Id'] }));
```

The library functions take the same list as their last argument, e.g. `redactLog(log, ['customerRef'])`.

## Where it looks

| Location | Example |
| --- | --- |
| Headers | `Authorization: [REDACTED]` |
| JSON bodies, at any depth, including arrays | `{"user":{"password":"[REDACTED]"}}` |
| JSON sent as a string | `'{"token":"[REDACTED]"}'` |
| JSON lines, event streams and cut-off JSON | `data: {"token":"[REDACTED]"}` |
| XML, multipart forms, GraphQL arguments | `<password>[REDACTED]</password>` |
| Nested names | `user[token]=…`, `auth.password=…` |
| Form bodies (`a=1&b=2`) | `user=ada&password=%5BREDACTED%5D` |
| URL query strings and fragments, also in headers like `Location` | `/search?q=x&api_key=%5BREDACTED%5D` |
| URL passwords | `https://ada:%5BREDACTED%5D@host/` |
| Plain text, anywhere | `Your API key is [REDACTED]` |

In form bodies and URLs the placeholder is URL-encoded (`%5BREDACTED%5D`), so the result is still a valid URL.

Masking never changes the value you pass in: it returns a copy. Circular objects are shown as `[Circular]`, and nesting deeper than 100 levels as `[TOO DEEP]`, so a hostile body can't crash your app.

## Limits

Redaction is a safety net, not a guarantee. It masks a value only when its **name** or its **format** gives it away, so these stay visible:

```json
{ "customerReference": "some-secret-value", "note": "my password is hunter2" }
```

The same goes for a token in a URL path (`/reset/3f9c…`), a custom header like `X-Customer-Ref`, or a key in a format not on the list above. Add your own names with `redactFields`; for anything else, adjust the log in your own `logger` (or in `transformLog` on Fastify, which sees the raw entry).

## Storage and security

- **`history.json` is always redacted.** <kbd>F9</kbd> and `--no-redact` only change what's on screen; what's written to disk is masked either way. Bodies over 256 KB are replaced with a placeholder there.
- **Files are private to you.** `history.json`, collections, `-o` logs and `exportJson` files are written readable by your user only (`0600`), and folders that API Debugger creates are owner-only (`0700`). When the TUI starts, it tightens the data folder and `history.json` that older versions left readable to everyone. (On Windows, files in your user folder are already private.)
- **Collections are not redacted.** They hold what you typed, so keep secrets out of them with <code v-pre>{{$env.NAME}}</code>. The TUI warns when you save a request with a literal secret.
- **Environment variables need your OK.** A collection you didn't write, such as one in a repository you cloned, could use <code v-pre>{{$env.NAME}}</code> to send your secrets to any host. Before the TUI sends a request that uses environment variables, it names them and the exact origin (scheme, host and port) and asks. The answer lasts until you quit, for that request, origin, variable names and values: if any of them changes, it asks again.
- **So do file uploads.** A collection could also name a file to upload, so the TUI asks first, showing the path and the origin. [`run`](./testing#permissions) can't ask: it needs `--allow-env` and `--allow-upload`, and never uploads hidden files (such as `.env`) or files from outside the current folder.
- **Environment variables stay where you sent them.** Their values are masked wherever they show up (screen, `history.json`, errors), even under a harmless name like `X-Tenant-Ref` or echoed back by the server. A request that carries them doesn't follow a redirect to another origin, so an approved host can't pass them on: you see the 3xx response instead.
- **The CLI tells you.** It masks the values and stops at redirects to another origin in the same way. It doesn't ask first (you typed the command), but when environment variables go to a host that came from a <code v-pre>{{variable}}</code>, or their placeholders came from a file (`-d @file`), it prints a `note:` on stderr naming them and the destination.
- **Redirects don't leak credentials.** When a redirect leads to another host, every sensitive header (API keys and tokens, not only `Authorization` and `Cookie`) is dropped before following it.
- **The terminal stays yours.** Escape sequences in URLs, headers and bodies (from a server or, with the middleware, a client) are shown as text like `\x1b]52;…` instead of being run, so they can't change your clipboard or title, clear the screen or fake output. `--raw` keeps the exact bytes when you pipe it to a file or another program.
- **Your files aren't overwritten.** `-o` and `exportJson` refuse a file that isn't a JSON log, and a collection file that can't be read is left as it is (the TUI names it when it starts).
- **Large responses are capped.** The CLI and TUI keep at most 10 MB of a response body (`--max-body` changes it). The middleware's `exportJson` file keeps the newest 1000 entries (`exportMaxEntries`).

Your `logger` and `exportJson` file receive the logged data, redacted unless you set `redact: false`. The logger is your own code, so where it sends the data is up to you. Treat log files like any other file that may contain personal data.

## Using it directly

```ts
import { redactHeaders, redactBody, redactUrl, redactLog, redactSecretsInText, isSensitiveField } from 'api-debugger';

redactHeaders({ Authorization: 'Bearer x', Accept: '*/*' });
// { Authorization: '[REDACTED]', Accept: '*/*' }

redactBody({ user: { email: 'a@b.c', apiKey: 'k' }, max_tokens: 100 });
// { user: { email: 'a@b.c', apiKey: '[REDACTED]' }, max_tokens: 100 }

redactUrl('https://x.io/?page=2&access_token=abc');
// 'https://x.io/?page=2&access_token=%5BREDACTED%5D'

redactSecretsInText('Your API key is sk_live_51HxYzAbCdEfGhIjKl');
// 'Your API key is [REDACTED]'

isSensitiveField('clientSecret'); // true
isSensitiveField('customerRef', ['customerRef']); // true
```

See the [library API](/reference/api#redaction) for every function.
