import pg from 'pg';
import { createApp } from './app.js';
import { initializeDatabase } from './db.js';
import { normalizeRegion } from './region.js';
import { isRole } from './roles.js';

async function main() {
  const { DATABASE_URL, PORT } = process.env;
  if (!DATABASE_URL) throw new Error('DATABASE_URL is required');

  const pool = new pg.Pool({ connectionString: DATABASE_URL });
  try {
    const [command, first, second, third] = process.argv.slice(2);
    if (command === 'set-admin' || command === 'set-role') {
      const role = command === 'set-admin' ? 'admin' : first;
      const email = (command === 'set-admin' ? first : second)?.trim().toLowerCase();
      const regionArg = command === 'set-admin' ? second : third;
      const region = normalizeRegion(regionArg);
      if (!email || !isRole(role) || (regionArg !== undefined && !region)) {
        throw new Error('Usage: npm run set-role -- <customer|manager|admin|support> <email> [region]');
      }
      await initializeDatabase(pool);
      const result = await pool.query('UPDATE users SET role = $1, region = COALESCE($3, region) WHERE email = $2', [
        role, email, region
      ]);
      if (!result.rowCount) throw new Error('User not found');
      console.log(`${email}: ${role}`);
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
