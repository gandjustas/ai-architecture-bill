import { hash } from 'bcryptjs';
import { pool } from '../db';
import { asEmail, asPassword } from '../validate';

const staffRoles = ['admin', 'manager', 'support'] as const;

async function main() {
  const [emailArg, passwordArg, roleArg = 'admin'] = process.argv.slice(2);
  if (!emailArg || !passwordArg) {
    console.error(
      'Usage: npm run create:admin -- <email> <password> [admin|manager|support]'
    );
    process.exit(1);
  }
  if (!staffRoles.includes(roleArg as (typeof staffRoles)[number])) {
    console.error(`Роль должна быть одной из: ${staffRoles.join(', ')}`);
    process.exit(1);
  }
  const email = asEmail(emailArg);
  const password = asPassword(passwordArg);
  const passwordHash = await hash(password, 10);
  const { rows } = await pool.query(
    `INSERT INTO users (email, password_hash, role)
     VALUES ($1, $2, $3)
     ON CONFLICT (email) DO UPDATE SET role = EXCLUDED.role, password_hash = EXCLUDED.password_hash
     RETURNING id, email, role`,
    [email, passwordHash, roleArg]
  );
  console.log('Staff user:', rows[0]);
  await pool.end();
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
