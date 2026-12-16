import { createApp } from './app';
import { createTokenService } from './auth';
import { loadEnv, readConfig } from './config';
import { createPool } from './db';
import { StubPaymentGateway } from './payment/gateway';
import { migrate } from './schema';
import { ensureAdmin } from './services/users';

async function main(): Promise<void> {
  loadEnv();
  const config = readConfig();
  const pool = createPool(config.databaseUrl);
  await migrate(pool);
  if (config.adminEmail && config.adminPassword) {
    await ensureAdmin(pool, config.adminEmail, config.adminPassword);
  }

  const app = createApp({
    pool,
    tokens: createTokenService(config.jwtSecret, config.jwtExpiresIn),
    gateway: new StubPaymentGateway(),
  });
  const server = app.listen(config.port, () => {
    console.log(`Order service listening on port ${config.port}`);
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
