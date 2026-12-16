import 'dotenv/config';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pool } from '../db';

async function main() {
  // Same relative path from src/scripts (tsx) and dist/scripts (compiled).
  const schemaPath = path.resolve(__dirname, '../../db/schema.sql');
  const sql = readFileSync(schemaPath, 'utf8');
  await pool.query(sql);
  console.log(`Applied ${schemaPath}`);
}

main()
  .catch((err) => {
    console.error('Migration failed:', err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
