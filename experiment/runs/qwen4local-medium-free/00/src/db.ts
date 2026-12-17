import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { Pool, QueryResult } from 'pg';
import { config } from './config';

export const pool = new Pool({ connectionString: config.databaseUrl });

export function query(text: string, params?: unknown[]): Promise<QueryResult> {
  return pool.query(text, params);
}

/**
 * Applies schema.sql (idempotent) and seeds the admin account
 * from environment variables on the first start.
 */
export async function initDb(): Promise<void> {
  const schemaPath = path.join(__dirname, '..', 'schema.sql');
  const schema = fs.readFileSync(schemaPath, 'utf8');
  await pool.query(schema);

  const existing = await query('SELECT 1 FROM users WHERE email = $1', [
    config.adminEmail,
  ]);
  if (existing.rowCount === 0) {
    const hash = await bcrypt.hash(config.adminPassword, 10);
    await query(
      `INSERT INTO users (email, password_hash, name, role)
       VALUES ($1, $2, $3, 'admin')`,
      [config.adminEmail, hash, 'Administrator'],
    );
    console.log(`Admin account seeded: ${config.adminEmail}`);
  }
}