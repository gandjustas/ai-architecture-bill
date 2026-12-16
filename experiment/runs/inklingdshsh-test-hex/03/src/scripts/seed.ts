import { loadConfig } from '../config.js';
import { createDeps } from '../composition.js';
import { ScryptPasswordHasher } from '../infrastructure/auth/scryptPasswordHasher.js';

/**
 * Seeds the database with an admin account and a few sample products.
 * Idempotent: existing email is left untouched.
 *
 *   npm run seed
 *
 * Env: ADMIN_EMAIL (default admin@example.com), ADMIN_PASSWORD (default admin-password-change-me)
 */
async function main(): Promise<void> {
  const config = loadConfig();
  const deps = await createDeps(config);
  const hasher = new ScryptPasswordHasher();

  const adminEmail = (process.env.ADMIN_EMAIL ?? 'admin@example.com').trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD ?? 'admin-password-change-me';

  const existing = await deps.users.findByEmail(adminEmail);
  if (existing) {
    console.log(`admin user ${adminEmail} already exists, skipping`);
  } else {
    const passwordHash = await hasher.hash(adminPassword);
    await deps.users.create({ email: adminEmail, passwordHash, role: 'admin' });
    console.log(`created admin user ${adminEmail}`);
  }

  const products = await deps.listProducts.execute();
  if (products.length === 0) {
    const samples = [
      { name: 'Wireless mouse', priceKopecks: 199900, stock: 50 },
      { name: 'Mechanical keyboard', priceKopecks: 499900, stock: 30 },
      { name: 'USB-C hub', priceKopecks: 149900, stock: 100 },
    ];
    for (const s of samples) {
      const p = await deps.createProduct.execute(s);
      console.log(`created product ${p.name} (${p.id})`);
    }
  }

  await deps.pool.end();
}

main().catch((err) => {
  console.error('seed failed', err);
  process.exit(1);
});
