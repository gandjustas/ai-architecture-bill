import { once } from 'node:events';
import { createApp } from './app';
import { createPool } from './db';
import { migrate } from './migrate';

async function main() {
  const port = Number(process.env.PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535');

  const pool = createPool();
  pool.on('error', error => console.error('Idle database connection error', error));
  try {
    await migrate(pool);
    const server = createApp(pool).listen(port);
    await once(server, 'listening');
    console.log(`Orders API listening on port ${port}`);

    function stop() {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      server.close(error => {
        if (error) {
          console.error(error);
          process.exitCode = 1;
        }
        pool.end().catch(poolError => {
          console.error(poolError);
          process.exitCode = 1;
        });
      });
    }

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
