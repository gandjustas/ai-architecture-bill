import { createApplication } from './composition-root';

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is required');
  }
  const tokenSecret = process.env.TOKEN_SECRET ?? 'dev-only-insecure-secret';
  if (process.env.NODE_ENV === 'production' && !process.env.TOKEN_SECRET) {
    throw new Error('TOKEN_SECRET environment variable is required in production');
  }
  const port = Number(process.env.PORT ?? 3000);

  const application = createApplication({ databaseUrl, tokenSecret });
  await application.migrate();
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    // the administrator sees the orders of this region
    const adminRegion = process.env.ADMIN_REGION ?? 'main';
    await application.ensureAdmin(process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD, adminRegion);
  }

  const server = application.app.listen(port, () => {
    console.log(`Listening on port ${port}`);
  });

  const shutdown = () => {
    server.close(() => {
      void application.close().then(() => process.exit(0));
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
