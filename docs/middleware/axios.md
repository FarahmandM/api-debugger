# Axios

Wrap any axios instance to log the requests it makes:

```ts
import axios from 'axios';
import { createDebugAxios } from 'api-debugger/middleware/axios';

const api = createDebugAxios(
  axios.create({ baseURL: 'https://api.example.com', headers: { Authorization: `Bearer ${token}` } }),
  { verbose: true }
);

await api.get('/users', { params: { page: 2 } });
```

```
GET https://api.example.com/users?page=2
→ Headers:
  Accept: application/json, text/plain, */*
  Authorization: [REDACTED]

← 200 OK
…
Duration: 143ms
```

`createDebugAxios` adds interceptors and returns **the same instance**, so you can also call it on the default export: `createDebugAxios(axios)`.

## What gets logged

| Outcome | Logged as |
| --- | --- |
| 2xx/3xx response | The response |
| HTTP error (4xx/5xx) | The response. The promise still rejects as usual |
| Network error, timeout or cancellation | Status `0` and `error`, e.g. `ECONNREFUSED: connect ECONNREFUSED 127.0.0.1:9`. The promise still rejects |

The logged URL includes `baseURL` and `params`. Sensitive query parameters are masked.

## Options

The [common options](./#common-options): `redact`, `redactFields`, `verbose`, `exportJson`, `exportMaxEntries`, `logger`.
