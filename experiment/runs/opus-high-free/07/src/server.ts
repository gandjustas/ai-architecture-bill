import 'dotenv/config';
import { createApp } from './app';
import { config } from './config';
import { pool } from './db';
import { startNotificationDispatcher } from './notifications';

const app = createApp();
const server = app.listen(config.port, () => {
  console.log(`Shop order service listening on port ${config.port}`);
});
// Retries notifications that were not sent right after their transaction committed.
const stopNotificationDispatcher = startNotificationDispatcher();

function shutdown(signal: string) {
  console.log(`${signal} received, shutting down`);
  stopNotificationDispatcher();
  server.close(() => {
    pool.end().finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
