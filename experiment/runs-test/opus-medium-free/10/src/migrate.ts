import { createPool, migrate } from './db';
import { ensureAdmin } from './service';

async function main() {
  const pool = createPool();
  try {
    await migrate(pool);
    await ensureAdmin(pool, process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD, process.env.ADMIN_REGION);
    console.log('Migrations applied');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
