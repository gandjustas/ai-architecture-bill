import { loadConfig } from './config';
import { createApp } from './app';

const config = loadConfig();
const { app, pool } = createApp(config);

const server = app.listen(config.port, () => {
  // eslint-disable-next-line no-console
  console.log(`Orders service listening on port ${config.port}`);
});

async function shutdown() {
  server.close();
  await pool.end();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
