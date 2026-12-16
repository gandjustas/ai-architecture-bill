import { createApp } from './app.js';
import { createPool, migrate } from './db.js';
import { ensureAdmin } from './users.js';

async function main() {
  const pool = createPool();
  await migrate(pool);

  const { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_REGION } = process.env;
  if (ADMIN_EMAIL && ADMIN_PASSWORD) {
    await ensureAdmin(pool, ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_REGION ?? null);
  }

  const port = Number(process.env.PORT ?? 3000);
  const server = createApp({ pool }).listen(port, () => {
    console.log(`listening on :${port}`);
  });

  const shutdown = () => {
    server.close(() => void pool.end().then(() => process.exit(0)));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
