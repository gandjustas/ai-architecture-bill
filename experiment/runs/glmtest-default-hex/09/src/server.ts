import { bootstrap } from './composition/container';

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is required');
  }
  const port = Number(process.env.PORT ?? 3000);

  const running = await bootstrap({
    databaseUrl,
    schema: process.env.DATABASE_SCHEMA ?? 'public',
    adminEmail: process.env.ADMIN_EMAIL,
    adminPassword: process.env.ADMIN_PASSWORD,
    adminRegion: process.env.ADMIN_REGION,
    managerEmail: process.env.MANAGER_EMAIL,
    managerPassword: process.env.MANAGER_PASSWORD,
    managerRegion: process.env.MANAGER_REGION,
    supportEmail: process.env.SUPPORT_EMAIL,
    supportPassword: process.env.SUPPORT_PASSWORD,
    supportRegion: process.env.SUPPORT_REGION,
    tokenSecret: process.env.TOKEN_SECRET,
    tokenTtlSeconds: process.env.TOKEN_TTL_SECONDS
      ? Number(process.env.TOKEN_TTL_SECONDS)
      : undefined,
  });

  const server = running.app.listen(port, () => {
    console.log(`order-service listening on port ${port}`);
  });

  const shutdown = async (): Promise<void> => {
    server.close();
    await running.close();
    process.exit(0);
  };
  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });
}

main().catch((error) => {
  console.error('failed to start order-service:', error);
  process.exit(1);
});
