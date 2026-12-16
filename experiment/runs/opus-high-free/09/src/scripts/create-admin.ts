import 'dotenv/config';
import { hashPassword } from '../auth';
import { pool } from '../db';
import { assertRegionExists, regionCodeSchema } from '../regions';

/**
 * Creates an administrator of a region or promotes an existing user (resetting the
 * password and setting the region). Administrators work only with their region's orders.
 * Usage: npm run create-admin -- <email> <password> <region>
 *    or: ADMIN_EMAIL=... ADMIN_PASSWORD=... ADMIN_REGION=RU-MOW npm run create-admin
 */
async function main() {
  const email = (process.argv[2] ?? process.env.ADMIN_EMAIL ?? '').trim().toLowerCase();
  const password = process.argv[3] ?? process.env.ADMIN_PASSWORD ?? '';
  const rawRegion = process.argv[4] ?? process.env.ADMIN_REGION ?? '';

  if (!email || !email.includes('@')) throw new Error('Admin email is required');
  if (password.length < 8 || Buffer.byteLength(password, 'utf8') > 72) {
    throw new Error('Admin password must be 8+ characters and at most 72 bytes');
  }
  const parsedRegion = regionCodeSchema.safeParse(rawRegion);
  if (!parsedRegion.success) throw new Error('Admin region is required, e.g. RU-MOW (see the regions table)');
  const region = parsedRegion.data;
  await assertRegionExists(pool, region);

  const passwordHash = await hashPassword(password);
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO users (email, password_hash, role, region)
     VALUES ($1, $2, 'admin', $3)
     ON CONFLICT (email) DO UPDATE
       SET role = 'admin', password_hash = EXCLUDED.password_hash, region = EXCLUDED.region
     RETURNING id`,
    [email, passwordHash, region],
  );
  console.log(`Admin ${email} of region ${region} ready (id=${rows[0].id})`);
}

main()
  .catch((err) => {
    console.error('Failed to create admin:', (err as Error).message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
