# Log format

Every integration produces the same `LogData` object, and `-o`, `exportJson` and `history.json` store arrays of them.

```ts
interface LogData {
  request: {
    method: string;                   // 'POST'
    url: string;                      // full URL (server middleware: path + query)
    headers: Record<string, string>;  // lower-case names for servers; as given for clients
    body?: unknown;                   // parsed JSON, text, or a placeholder
    form?: true;                      // the body was a multipart form
    jarCookies?: string[];            // names of the cookies added from a cookie jar
  };
  response: {
    status: number;                   // 0 when no response arrived
    statusText: string;               // 'Created', 'Network Error', …
    headers: Record<string, string>;
    body?: unknown;
  };
  duration: number;                   // milliseconds, rounded
  timestamp: string;                  // ISO 8601, when the exchange finished
  error?: string;                     // set when the request failed without a response
}
```

## Example

```json
{
  "request": {
    "method": "POST",
    "url": "https://jsonplaceholder.typicode.com/posts",
    "headers": {
      "Content-Type": "application/json",
      "Authorization": "[REDACTED]"
    },
    "body": { "title": "Hello", "userId": 1 }
  },
  "response": {
    "status": 201,
    "statusText": "Created",
    "headers": {
      "content-type": "application/json; charset=utf-8",
      "set-cookie": "[REDACTED]"
    },
    "body": { "title": "Hello", "userId": 1, "id": 101 }
  },
  "duration": 412,
  "timestamp": "2026-12-13T21:07:00.512Z"
}
```

## Bodies

| Sent or received | Stored as |
| --- | --- |
| JSON text | The parsed value |
| Other text | The string |
| `Buffer` / `Uint8Array` | Decoded as UTF-8, then as above |
| `URLSearchParams` / `FormData` | An object (`FormData` files become `[file name]`, repeated names a list, and the request gets `"form": true`) |
| Binary data | `"[BINARY - n bytes]"` |
| Streams | `"[stream]"` |
| Over `maxBodySize` (middleware), or over 256 KB in `history.json` | `"[BODY TOO LARGE - n bytes]"` |
| Over `--max-body` / `maxBodyBytes` (CLI, TUI, `executeRequest`; default 10 MB) | `"[BODY TOO LARGE - over n bytes]"` |
| Nested more than 100 levels deep (when redacted) | `"[TOO DEEP]"` at that depth |
| Empty | Omitted |

## Multi-value headers

Repeated headers are joined with `, ` (e.g. two `set-cookie` values become one string). Header names keep the case they arrived with: Node servers lower-case them, `fetch` responses are lower-case, and the headers you send keep your casing.

::: tip Upgrading from 0.0.1?
Version 2 stores `timestamp` as an ISO string, not a `Date`, so logs round-trip through JSON unchanged.
:::
