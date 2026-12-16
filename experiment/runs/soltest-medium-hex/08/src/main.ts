import { once } from 'node:events';
import { composeApp } from './composition';
import { configuredPort, requiredEnv } from './config';
import { database, migrate } from './infrastructure/database';

async function main(): Promise<void> {
  const port = configuredPort();
  const pool = database(requiredEnv('DATABASE_URL'));
  pool.on('error', error => console.error('PostgreSQL connection error', error));
  try {
    await migrate(pool);
    const server = composeApp(pool).listen(port);
    await once(server, 'listening');
    console.log(`Shop API listening on port ${port}`);

    const stop = () => {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      server.close(error => {
        if (error) {
          console.error(error);
          process.exitCode = 1;
        }
        pool.end().catch(error => {
          console.error(error);
          process.exitCode = 1;
        });
      });
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } catch (error) {
    await pool.end();
    throw error;
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
