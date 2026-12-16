import { createApp } from './app.js';
import { openPool } from './infrastructure/postgres.js';

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error('PORT must be an integer between 1 and 65535');
}

const pool = openPool();
pool.on('error', error => console.error('PostgreSQL connection error', error));
createApp(pool).listen(port, () => console.log(`Listening on port ${port}`));
