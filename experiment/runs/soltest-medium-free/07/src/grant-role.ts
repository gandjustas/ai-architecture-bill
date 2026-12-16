import { userRoles } from './auth';
import { createPool } from './db';

async function grantRole(emailInput: string | undefined, roleInput: string | undefined, usage: string) {
  const email = emailInput?.trim().toLowerCase();
  const role = userRoles.find(value => value === roleInput);
  if (!email || !role) throw new Error(`Usage: ${usage}`);

  const pool = createPool();
  try {
    const result = await pool.query('UPDATE users SET role = $2 WHERE email = $1', [email, role]);
    if (!result.rowCount) throw new Error('Register this user before assigning a role');
    console.log(`Role ${role} granted to ${email}`);
  } finally {
    await pool.end();
  }
}

export function runRoleGrant(email: string | undefined, role: string | undefined, usage: string) {
  grantRole(email, role, usage).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (require.main === module) {
  runRoleGrant(process.argv[2], process.argv[3], 'npm run role:grant -- EMAIL customer|admin|manager|support');
}
