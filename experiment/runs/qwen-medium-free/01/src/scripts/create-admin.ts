import { hash } from 'bcryptjs';
import { pool } from '../db';
import { asEmail, asPassword } from '../validate';

async function main() {
  const [emailArg, passwordArg] = process.argv.slice(2);
  if (!emailArg || !passwordArg) {
    console.error('Usage: npm run create:admin -- <email> <password>');
    process.exit(1);
  }
  const email = asEmail(emailArg);
  const password = asPassword(passwordArg);
  const passwordHash = await hash(password, 10);
  const { rows } = await pool.query(
    `INSERT INTO users (email, password_hash, role)
     VALUES ($1, $2, 'admin')
     ON CONFLICT (email) DO UPDATE SET role = 'admin', password_hash = EXCLUDED.password_hash
     RETURNING id, email, role`,
    [email, passwordHash]
  );
  console.log('Admin user:', rows[0]);
  await pool.end();
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
