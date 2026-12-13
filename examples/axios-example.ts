import axios from 'axios';
import { createDebugAxios } from 'api-debugger/middleware/axios';

const api = createDebugAxios(axios.create({ baseURL: 'https://jsonplaceholder.typicode.com' }), {
  verbose: true,
  exportJson: 'axios-log.json',
});

await api.get('/posts/1');
await api.post('/posts', { title: 'Hello', password: 'masked in the log' });
