import { Pool } from "pg";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
async function promote() {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email) throw new Error("Usage: npm run admin -- email");
  const result = await pool.query("UPDATE users SET role='admin' WHERE email=$1", [email]);
  if (!result.rowCount) throw new Error("User not found");
}
promote().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
