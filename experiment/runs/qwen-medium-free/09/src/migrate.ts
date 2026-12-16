import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { pool } from './db';

async function main() {
  const dir = join(process.cwd(), 'migrations');
  const files = readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  for (const file of files) {
    await pool.query(readFileSync(join(dir, file), 'utf8'));
    console.log(`Applied ${file}`);
  }
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
