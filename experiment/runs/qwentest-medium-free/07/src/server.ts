import { createApp } from './app';
import { migrate, pool } from './db';

async function main() {
  await migrate();
  const port = Number(process.env.PORT) || 3000;
  const app = createApp();
  const server = app.listen(port, () => {
    console.log(`shop-orders-service listening on port ${port}`);
  });
  const shutdown = () => {
    server.close(() => {
      pool.end().then(() => process.exit(0));
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});