import { userRoles } from './auth';
import { createPool } from './db';
import { parseRegion } from './delivery';

async function grantRole(emailInput: string | undefined, roleInput: string | undefined, regionInput: string | undefined, usage: string) {
  const email = emailInput?.trim().toLowerCase();
  const role = userRoles.find(value => value === roleInput);
  if (!email || !role) throw new Error(`Usage: ${usage}`);
  const region = regionInput === undefined ? null : parseRegion(regionInput);

  const pool = createPool();
  try {
    const result = await pool.query('UPDATE users SET role = $2, region = COALESCE($3, region) WHERE email = $1', [email, role, region]);
    if (!result.rowCount) throw new Error('Register this user before assigning a role');
    console.log(`Role ${role} granted to ${email}`);
  } finally {
    await pool.end();
  }
}

export function runRoleGrant(email: string | undefined, role: string | undefined, region: string | undefined, usage: string) {
  grantRole(email, role, region, usage).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (require.main === module) {
  runRoleGrant(process.argv[2], process.argv[3], process.argv[4], 'npm run role:grant -- EMAIL customer|admin|manager|support [REGION]');
}
