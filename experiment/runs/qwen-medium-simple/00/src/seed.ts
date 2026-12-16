import crypto from 'crypto';
import { pool } from './db';

async function main() {
  const email = (process.env.ADMIN_EMAIL ?? 'admin@shop.local').toLowerCase();
  const password = process.env.ADMIN_PASSWORD ?? 'admin123';
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = salt + ':' + crypto.scryptSync(password, salt, 64).toString('hex');
  await pool.query(
    `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, 'admin')
     ON CONFLICT (email) DO NOTHING`,
    [email, hash]
  );
  await pool.query(
    `INSERT INTO products (name, price_kopecks, stock)
     SELECT * FROM (VALUES ('Футболка', 199900, 50), ('Кружка', 59900, 100), ('Наушники', 999900, 10))
       AS v(name, price_kopecks, stock)
     WHERE NOT EXISTS (SELECT 1 FROM products)`
  );
  console.log(`Админ: ${email} / ${password}`);
  await pool.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
