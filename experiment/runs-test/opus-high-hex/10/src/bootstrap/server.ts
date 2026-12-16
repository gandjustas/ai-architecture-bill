import { loadConfig } from './config';
import { buildContainer } from './container';

async function main(): Promise<void> {
  const config = loadConfig();
  const container = buildContainer({ ...config, logMail: true });
  await container.init();
  const server = container.app.listen(config.port, () => {
    console.log(`Orders service listening on http://localhost:${config.port}`);
  });

  const shutdown = (): void => {
    server.close(() => {
      void container.close().finally(() => process.exit(0));
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
