import { createPool } from './db';

async function main() {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email) throw new Error('Usage: npm run admin:grant -- EMAIL');
  const pool = createPool();
  try {
    const result = await pool.query("UPDATE users SET role = 'admin' WHERE email = $1", [email]);
    if (!result.rowCount) throw new Error('Register this user before granting the admin role');
    console.log(`Administrator role granted to ${email}`);
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
