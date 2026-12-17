import { createApp } from './app';
import { config } from './config';
import { initDb } from './db';

async function main() {
  await initDb();
  const app = createApp();
  app.listen(config.port, () => {
    console.log(`Shop orders service listening on http://localhost:${config.port}`);
  });
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});