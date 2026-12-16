import { createApp } from './app';
import { runMigrations } from './db/migrate';
import { pool } from './db';
import { config } from './config';

async function main(): Promise<void> {
  await runMigrations();
  const app = createApp();
  app.listen(config.port, () => {
    console.log(`Shop order service listening on port ${config.port}`);
  });

  const shutdown = async (): Promise<void> => {
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error('Failed to start the service:', error);
  process.exit(1);
});
