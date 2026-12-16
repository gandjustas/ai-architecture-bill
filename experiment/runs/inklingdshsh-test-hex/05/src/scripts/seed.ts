import { loadConfig } from '../config.js';
import { createDeps } from '../composition.js';
import { ScryptPasswordHasher } from '../infrastructure/auth/scryptPasswordHasher.js';

/**
 * Seeds the database with staff accounts (admin, manager, support) and sample products.
 * Idempotent: existing email is left untouched.
 *
 *   npm run seed
 *
 * Env: ADMIN_EMAIL / ADMIN_PASSWORD (default admin@example.com / admin-password-change-me)
 *      MANAGER_EMAIL / MANAGER_PASSWORD (default manager@example.com / manager-password-change-me)
 *      SUPPORT_EMAIL / SUPPORT_PASSWORD (default support@example.com / support-password-change-me)
 */
async function ensureAccount(
  deps: Awaited<ReturnType<typeof createDeps>>,
  hasher: ScryptPasswordHasher,
  role: 'admin' | 'manager' | 'support',
  email: string,
  password: string,
): Promise<void> {
  const existing = await deps.users.findByEmail(email);
  if (existing) {
    console.log(`${role} user ${email} already exists, skipping`);
    return;
  }
  const passwordHash = await hasher.hash(password);
  await deps.users.create({ email, passwordHash, role });
  console.log(`created ${role} user ${email}`);
}

async function main(): Promise<void> {
  const config = loadConfig();
  const deps = await createDeps(config);
  const hasher = new ScryptPasswordHasher();

  await ensureAccount(
    deps, hasher, 'admin',
    (process.env.ADMIN_EMAIL ?? 'admin@example.com').trim().toLowerCase(),
    process.env.ADMIN_PASSWORD ?? 'admin-password-change-me',
  );
  await ensureAccount(
    deps, hasher, 'manager',
    (process.env.MANAGER_EMAIL ?? 'manager@example.com').trim().toLowerCase(),
    process.env.MANAGER_PASSWORD ?? 'manager-password-change-me',
  );
  await ensureAccount(
    deps, hasher, 'support',
    (process.env.SUPPORT_EMAIL ?? 'support@example.com').trim().toLowerCase(),
    process.env.SUPPORT_PASSWORD ?? 'support-password-change-me',
  );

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
