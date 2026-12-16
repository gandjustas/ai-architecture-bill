import { Pool } from 'pg'
import { normalizeEmail } from './users/application'
import { PgUsers } from './users/infrastructure/postgres'
async function promote() {
  const email = normalizeEmail(process.argv[2])
  const pool = new Pool({connectionString:process.env.DATABASE_URL})
  try {
    if (!await new PgUsers(pool).promote(email)) throw new Error('User not found')
    console.log('Administrator role granted to', email)
  } finally { await pool.end() }
}
promote().catch(error => { console.error(error.message); process.exitCode = 1 })
