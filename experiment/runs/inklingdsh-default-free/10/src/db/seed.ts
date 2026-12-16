import { pool } from '../db';
import { migrate } from './migrate';
import { createUser } from '../services/authService';
import { createProduct } from '../services/productService';

/**
 * Seeds an initial admin account and a few demo products.
 * Safe to run repeatedly — existing email/products are skipped.
 */
async function main(): Promise<void> {
  await migrate();

  const adminEmail = process.env.ADMIN_EMAIL ?? 'admin@example.com';
  const adminPassword = process.env.ADMIN_PASSWORD ?? 'change-me-now';
  const adminRegion = process.env.ADMIN_REGION ?? 'unknown';

  const { rows } = await pool.query('SELECT id FROM users WHERE email = $1', [adminEmail]);
  if (rows.length === 0) {
    await createUser({ email: adminEmail, password: adminPassword, role: 'admin', region: adminRegion });
    console.log(`[seed] created admin account: ${adminEmail} (region: ${adminRegion})`);
  } else {
    console.log(`[seed] admin account already exists: ${adminEmail}`);
  }

  const demoAccounts = [
    {
      email: process.env.MANAGER_EMAIL ?? 'manager@example.com',
      password: process.env.MANAGER_PASSWORD ?? 'change-me-now',
      region: process.env.MANAGER_REGION ?? 'unknown',
      role: 'manager' as const,
    },
    {
      email: process.env.SUPPORT_EMAIL ?? 'support@example.com',
      password: process.env.SUPPORT_PASSWORD ?? 'change-me-now',
      region: process.env.SUPPORT_REGION ?? 'unknown',
      role: 'support' as const,
    },
  ];
  for (const account of demoAccounts) {
    const { rows: existing } = await pool.query('SELECT id FROM users WHERE email = $1', [account.email]);
    if (existing.length > 0) {
      console.log(`[seed] account already exists: ${account.email}`);
      continue;
    }
    await createUser({ email: account.email, password: account.password, role: account.role, region: account.region });
    console.log(`[seed] created account: ${account.email} (${account.role})`);
  }

  const demoProducts = [
    { name: 'T-shirt', description: 'Cotton T-shirt', price_kopecks: 199900, currency: 'RUB' as const, stock: 50 },
    { name: 'Hoodie', description: 'Warm hoodie', price_kopecks: 499900, currency: 'RUB' as const, stock: 30 },
    { name: 'Mug', description: 'Ceramic mug 350ml', price_kopecks: 39900, currency: 'RUB' as const, stock: 100 },
    { name: 'Bluetooth Earphones', description: 'Wireless earphones', price_kopecks: 2999, currency: 'USD' as const, stock: 40 },
  ];
  for (const p of demoProducts) {
    const { rows: existing } = await pool.query('SELECT id FROM products WHERE name = $1', [p.name]);
    if (existing.length > 0) continue;
    await createProduct(p);
    console.log(`[seed] created product: ${p.name}`);
  }

  await pool.end();
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[seed] failed:', err);
    process.exit(1);
  });
}
