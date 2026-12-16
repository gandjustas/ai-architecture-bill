import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';

export async function migrate(pool: Pool): Promise<void> {
  const sql = readFileSync(join(__dirname, '..', '..', 'db', 'schema.sql'), 'utf8');
  await pool.query(sql);
}

if (require.main === module) {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  migrate(pool).then(() => pool.end()).catch(e => { console.error(e); process.exit(1); });
}
