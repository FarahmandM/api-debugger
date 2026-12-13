import fastify from 'fastify';
import { fastifyDebugger } from 'api-debugger/middleware/fastify';

const app = fastify();

app.register(fastifyDebugger, {
  verbose: true,
  logErrorsOnly: false,
  excludePaths: ['/health'],
  exportJson: 'logs.json'
});

app.get('/health', async () => {
  return { status: 'ok' };
});

app.post('/login', async (request, reply) => {
  const { email, password } = request.body as any;
  
  if (email === 'admin@example.com' && password === 'secret') {
    return { token: 'jwt-token-here' };
  } else {
    reply.status(401);
    return { error: 'Invalid credentials' };
  }
});

app.listen({ port: 3000 }).then(() => {
  console.log('Server running on port 3000');
});