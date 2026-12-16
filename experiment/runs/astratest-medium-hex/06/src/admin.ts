import { Pool } from 'pg'
import { normalizeEmail } from './users/application'
import { PgUsers } from './users/infrastructure/postgres'
async function promote() {
  const email = normalizeEmail(process.argv[2])
  const role = process.argv[3] ?? 'admin'
  if (role !== 'admin' && role !== 'manager' && role !== 'support' && role !== 'buyer')
    throw new Error('Expected role: buyer, admin, manager or support')
  const pool = new Pool({connectionString:process.env.DATABASE_URL})
  try {
    if (!await new PgUsers(pool).setRole(email, role)) throw new Error('User not found')
    console.log('Assigned role', role, 'to', email)
  } finally { await pool.end() }
}
promote().catch(error => { console.error(error.message); process.exitCode = 1 })
