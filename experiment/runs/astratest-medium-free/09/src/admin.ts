import { Pool } from "pg";
import { parseRegion } from "./auth";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
async function promote() {
  const email = process.argv[2]?.trim().toLowerCase();
  const role = process.argv[3] ?? "admin";
  if (!email || !["customer","manager","support","admin"].includes(role))
    throw new Error("Usage: npm run admin -- email [customer|manager|support|admin] [region]");
  const region = process.argv[4] === undefined ? null : parseRegion(process.argv[4]);
  const result = await pool.query("UPDATE users SET role=$2,region=coalesce($3,region) WHERE email=$1", [email,role,region]);
  if (!result.rowCount) throw new Error("User not found");
}
promote().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
