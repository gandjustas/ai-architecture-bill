import { buildApplication } from './compositionRoot';
import { loadConfig } from './config';

async function main(): Promise<void> {
  const config = loadConfig();
  const app = buildApplication(config);
  await app.bootstrap();

  const server = app.http.listen(config.port, () => {
    console.log(`Сервис заказов слушает порт ${config.port}`);
  });

  const stop = () => {
    server.close(() => {
      app.shutdown().finally(() => process.exit(0));
    });
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
