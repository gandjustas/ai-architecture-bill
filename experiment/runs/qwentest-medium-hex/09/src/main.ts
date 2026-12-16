import { createServices } from './composition';
import { buildApp } from './http/app';
import { createPool, Database } from './infrastructure/db';
import { migrate } from './infrastructure/migrate';

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is required');
  }
  const port = Number(process.env.PORT ?? 3000);
  const tokenSecret = process.env.TOKEN_SECRET ?? 'dev-secret-change-me';

  const db = new Database(createPool(connectionString));
  await migrate(db);

  const app = buildApp(createServices(db, tokenSecret));
  const server = app.listen(port, () => {
    console.log(`shop-orders-service listening on port ${port}`);
  });

  const shutdown = () => {
    server.close(() => {
      void db.close().then(() => process.exit(0));
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
