import { Pool } from "pg";
import { initialize } from "./db";
import { createApp } from "./app";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
async function main() {
  await initialize(pool);
  const server = createApp(pool).listen(Number(process.env.PORT ?? 3000));
  const stop = () => server.close(() => { void pool.end(); });
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
main().catch(async error => {
  console.error(error.message);
  await pool.end();
  process.exitCode = 1;
});
