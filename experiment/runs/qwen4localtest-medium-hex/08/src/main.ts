import { createApp } from './app';
import { createContainer } from './di/container';

async function main(): Promise<void> {
  const container = createContainer();
  await container.schema.init();

  const app = createApp(container);
  const port = Number(process.env.PORT ?? 3000);

  const server = app.listen(port, () => {
    console.log(`Shop order service listening on http://localhost:${port}`);
  });

  const shutdown = async (): Promise<void> => {
    server.close();
    await container.pool.end();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});