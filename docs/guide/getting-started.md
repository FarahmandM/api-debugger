# Getting started

## Install

::: code-group

```bash [global]
npm install -g api-debugger
```

```bash [npx]
npx api-debugger
```

```bash [project]
npm install --save-dev api-debugger
```

:::

API Debugger needs Node.js 22.12 or newer. Check with `node --version`.

## Send your first request

```bash
api-debugger get https://jsonplaceholder.typicode.com/posts/1
```

```
GET https://jsonplaceholder.typicode.com/posts/1
← 200 OK
Duration: 182ms
```

Add `-v` to see headers and bodies:

```bash
api-debugger post https://httpbin.org/post \
  -H "x-api-key: my-secret-key" \
  -d '{"email":"ada@example.com","password":"hunter2"}' \
  -v
```

The API key and password show up as `[REDACTED]` in the output, but the real values are sent. More options are in the [CLI guide](./cli).

## Open the TUI

Run it with no arguments:

```bash
api-debugger
```

On first run the tree is empty. Press **F7** (or `n`) to create a request:

1. Leave the collection as `Default`, or type a new name.
2. **Tab** to *URL* and type `https://jsonplaceholder.typicode.com/posts/1`.
3. Press **F2** to save, then **F2** again to send it.

The response appears on the right. Press **F3** to switch between the *Request*, *Response* and *Headers* tabs, and **F10** to quit. Your request is now saved in `.api-debugger/collections/default.json`.

::: tip Try the example collection
The repository has a ready-made collection with variables:

```bash
git clone https://github.com/FarahmandM/api-debugger
cd api-debugger
npx api-debugger --dir examples/.api-debugger
```
:::

## Add it to your server

```ts
import express from 'express';
import { expressDebugger } from 'api-debugger/middleware/express';

const app = express();
app.use(express.json());
app.use(expressDebugger({ verbose: true, excludePaths: ['/health'] }));
```

Every request your server handles is now logged, with secrets masked. See [Middleware](/middleware/) for Fastify and Axios.

## Next steps

- [Interactive TUI](./tui): all keys and features
- [Collections & variables](./collections): organise requests and keep secrets out of files
- [Secret redaction](./redaction): exactly what is masked, and how to switch it off
