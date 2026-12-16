import pg from 'pg';
import { createApp } from './app.js';
import { initializeDatabase } from './db.js';

async function main() {
  const { DATABASE_URL, PORT } = process.env;
  if (!DATABASE_URL) throw new Error('DATABASE_URL is required');

  const pool = new pg.Pool({ connectionString: DATABASE_URL });
  try {
    if (process.argv[2] === 'set-admin') {
      const email = process.argv[3]?.trim().toLowerCase();
      if (!email) throw new Error('Usage: npm run set-admin -- email');
      await initializeDatabase(pool);
      const result = await pool.query("UPDATE users SET role = 'admin' WHERE email = $1", [email]);
      if (!result.rowCount) throw new Error('User not found');
      console.log(`Administrator: ${email}`);
      await pool.end();
      return;
    }

    const port = Number(PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Valid PORT is required');
    await initializeDatabase(pool);
    pool.on('error', (error) => console.error(error));
    const server = createApp(pool).listen(port, () => console.log(`Listening on port ${port}`));
    server.once('error', (error) => {
      console.error(error);
      process.exitCode = 1;
      void pool.end();
    });
    const stop = () => server.close(() => void pool.end());
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch (error) {
    await pool.end();
    throw error;
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
