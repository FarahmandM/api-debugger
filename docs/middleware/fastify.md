# Fastify

```ts
import fastify from 'fastify';
import { fastifyDebugger } from 'api-debugger/middleware/fastify';

const app = fastify();

await app.register(fastifyDebugger, {
  verbose: true,
  excludePaths: ['/health'],
});

app.post('/login', async (request, reply) => {
  reply.status(401);
  return { error: 'Invalid credentials' };
});

await app.listen({ port: 3000 });
```

The plugin is also the module's default export: `import fastifyDebugger from 'api-debugger/middleware/fastify'`.

## Notes

- The plugin is registered **without encapsulation**, like a plugin wrapped in `fastify-plugin`. Routes in child plugins registered afterwards are logged too.
- Response payloads are captured in the `onSend` hook, after serialization, so you see exactly what was sent. Streams are shown as `[stream]`.
- Tested with Fastify 5. The plugin declares support for Fastify 4 and later.

## transformLog

Fastify has one extra option: `transformLog(entry)` runs **before** redaction and can return a changed entry, or a promise of one. Use it to add context or drop noise:

```ts
await app.register(fastifyDebugger, {
  transformLog: (entry) => ({
    ...entry,
    request: {
      ...entry.request,
      headers: Object.fromEntries(
        Object.entries(entry.request.headers).filter(([name]) => !name.startsWith('sec-'))
      ),
    },
  }),
});
```

If `transformLog` throws, the error goes to `request.log` and the original entry is logged.

## Options

All [common](./#common-options) and [server](./#server-options-express-and-fastify) options, plus `transformLog`. The type is exported as `FastifyDebugOptions`.
