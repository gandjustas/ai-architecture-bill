import { connect, initialize } from './db';
import { createApp } from './app';

async function main() {
  const port = Number(process.env.PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Проверьте PORT');
  const pool = connect();
  await initialize(pool);
  const server = createApp(pool).listen(port, () => console.log('Порт', port));
  const shutdown = () => server.close(() => void pool.end());
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
main().catch(error => {
  console.error(error);
  process.exit(1);
});
