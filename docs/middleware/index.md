# Middleware

Log the HTTP traffic of your own Node.js code with the same readable, redacted output as the CLI.

| Integration | Import | Logs |
| --- | --- | --- |
| [Express](./express) | `api-debugger/middleware/express` | Requests your server handles |
| [Fastify](./fastify) | `api-debugger/middleware/fastify` | Requests your server handles |
| [Axios](./axios) | `api-debugger/middleware/axios` | Requests your client makes |

Each integration builds a [`LogData`](/reference/log-format) entry per request, redacts it, and then prints it, hands it to your `logger`, and/or appends it to a JSON file. Logging never throws into your app: if your logger or the export fails, the error is printed and the request carries on.

## Common options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `redact` | `boolean` | `true` | Mask secrets before logging and exporting. See [redaction](/guide/redaction) |
| `verbose` | `boolean` | `false` | Print headers and bodies, not only the status line |
| `redactFields` | `string[]` | `[]` | More header, field and query parameter names to mask, e.g. `['customerRef']` |
| `exportJson` | `string` | none | Append every entry to this JSON array file. Created if missing (readable by your user only), safe with concurrent requests |
| `exportMaxEntries` | `number` | `1000` | Only the newest entries are kept in the `exportJson` file |
| `logger` | `(log: LogData) => void` | console | Your own sink. Receives the already-redacted entry (unless `redact: false`) and replaces the console output. It's your code: where it sends the data is up to you |

## Server options (Express and Fastify)

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `excludePaths` | `string[]` | `[]` | Paths never logged. `'/health'` matches `/health` and `/health/live`, but not `/healthy` |
| `logErrorsOnly` | `boolean` | `false` | Only log responses with status ≥ 400 |
| `logRequestBody` | `boolean` | `true` | Capture request bodies |
| `logResponseBody` | `boolean` | `true` | Capture response bodies |
| `maxBodySize` | `number` | `10240` | Bodies larger than this many bytes are replaced with `[BODY TOO LARGE - n bytes]` |

## Sending logs elsewhere

```ts
import pino from 'pino';
import { expressDebugger } from 'api-debugger/middleware/express';

const log = pino();

app.use(
  expressDebugger({
    logger: (entry) =>
      log.info(
        { method: entry.request.method, url: entry.request.url, status: entry.response.status, ms: entry.duration },
        'http'
      ),
  })
);
```

To keep the default console format alongside your own sink, call `formatLog` yourself:

```ts
import { formatLog } from 'api-debugger';

expressDebugger({
  logger: (entry) => {
    console.log(formatLog(entry, { verbose: true, redact: false })); // already redacted
    metrics.observe(entry.duration);
  },
});
```

::: warning Use it for debugging
Capturing bodies costs memory and CPU. In production, consider `logErrorsOnly: true`, `logResponseBody: false` or a smaller `maxBodySize`, and keep `redact` on.
:::
