import { createApp } from './app';
import { createPool, migrate } from './db';
import { ensureAdmin } from './service';

async function main() {
  const pool = createPool();
  await migrate(pool);
  await ensureAdmin(pool, process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD, process.env.ADMIN_REGION);

  const jwtSecret = process.env.JWT_SECRET ?? 'dev-secret-change-me';
  if (!process.env.JWT_SECRET) console.warn('JWT_SECRET is not set, using an insecure development secret');

  const port = Number(process.env.PORT ?? 3000);
  const publicBaseUrl = process.env.PUBLIC_BASE_URL ?? `http://localhost:${port}`;
  const server = createApp({ pool, jwtSecret, publicBaseUrl }).listen(port, () => {
    console.log(`Order service listening on port ${port}`);
  });

  const shutdown = () => {
    server.close(() => {
      pool.end().finally(() => process.exit(0));
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
