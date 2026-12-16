import { app } from './app.js';
import { db } from './db.js';

const port = Number(process.env.PORT ?? 3000);
await db.query('SELECT 1 FROM users LIMIT 1');
const server = app.listen(port, () => console.log('HTTP-сервер слушает порт', port));

function shutdown() {
  server.close(() => void db.end());
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
