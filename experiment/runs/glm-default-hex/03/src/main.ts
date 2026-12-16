import * as http from 'node:http';
import { buildContainer } from './composition/container';
import { createHttpApp } from './shared/presentation/http/app';

async function bootstrap(): Promise<void> {
  const container = await buildContainer();
  const app = createHttpApp(container.routers);
  const server = http.createServer(app);
  server.listen(container.config.port, () => {
    console.log(`Order management service listening on http://localhost:${container.config.port}`);
  });

  const shutdown = (): void => {
    server.close(() => {
      container.pool
        .end()
        .then(() => process.exit(0))
        .catch(() => process.exit(0));
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrap().catch((error) => {
  console.error('Failed to start the service:', error);
  process.exit(1);
});
