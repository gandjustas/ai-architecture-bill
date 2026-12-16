import crypto from 'crypto';
import { pool } from './db';

async function main() {
  const email = (process.env.ADMIN_EMAIL ?? 'admin@shop.local').toLowerCase();
  const password = process.env.ADMIN_PASSWORD ?? 'admin123';
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = salt + ':' + crypto.scryptSync(password, salt, 64).toString('hex');
  await pool.query(
    `INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, 'admin', $3)
     ON CONFLICT (email) DO NOTHING`,
    [email, hash, process.env.ADMIN_REGION ?? 'Москва']
  );
  await pool.query(
    `INSERT INTO products (name, price_kopecks, stock, currency)
     SELECT * FROM (VALUES
       ('Футболка', 199900, 50, 'RUB'),
       ('Кружка', 59900, 100, 'RUB'),
       ('Наушники', 9999, 10, 'USD'),
       ('Кофе', 1299, 30, 'EUR'))
       AS v(name, price_kopecks, stock, currency)
     WHERE NOT EXISTS (SELECT 1 FROM products)`
  );
  console.log(`Админ: ${email} / ${password}`);
  await pool.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
