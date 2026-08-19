import express from 'express';
import { expressDebugger } from 'api-debugger/middleware/express';

const app = express();
app.use(express.json());

app.use(expressDebugger({
  verbose: true,
  logErrorsOnly: false,
  excludePaths: ['/health'],
  exportJson: 'logs.json'
}));

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.post('/login', (req, res) => {
  const { email, password } = req.body;
  
  if (email === 'admin@example.com' && password === 'secret') {
    res.json({ token: 'jwt-token-here' });
  } else {
    res.status(401).json({ error: 'Invalid credentials' });
  }
});

app.listen(3000, () => {
  console.log('Server running on port 3000');
});