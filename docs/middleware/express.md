# Express

```ts
import express from 'express';
import { expressDebugger } from 'api-debugger/middleware/express';

const app = express();
app.use(express.json()); // register body parsers first
app.use(
  expressDebugger({
    verbose: true,
    excludePaths: ['/health', '/metrics'],
    exportJson: 'logs/http.json',
  })
);

app.post('/login', (req, res) => {
  res.status(401).json({ error: 'Invalid credentials' });
});

app.listen(3000);
```

```
POST /login
→ Headers:
  content-type: application/json
  authorization: [REDACTED]
→ Body:
{
  "email": "ada@example.com",
  "password": "[REDACTED]"
}

← 401 Unauthorized
← Body:
{
  "error": "Invalid credentials"
}
Duration: 3ms
```

## Notes

- **Order matters.** Add `expressDebugger` after `express.json()` / `express.urlencoded()` so `req.body` is parsed, and before your routes.
- Response bodies are captured from `res.json()`, `res.send()` and `res.end()`. Buffers and JSON strings are decoded for display.
- If the client disconnects before the response finishes, the entry is still logged, with `error: "Client closed the connection before the response finished"`.
- `excludePaths` is checked against `req.path`, without the query string, relative to where the middleware is mounted.
- Tested with Express 4.

## Options

All [common](./#common-options) and [server](./#server-options-express-and-fastify) options. The options type is exported as `ExpressDebugOptions`:

```ts
import { expressDebugger, type ExpressDebugOptions } from 'api-debugger/middleware/express';
```
