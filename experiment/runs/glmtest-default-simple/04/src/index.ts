import { app } from './app';
import { initDb, pool } from './db';

async function main() {
  await initDb();
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, () => {
    console.log(`Orders service listening on port ${port}`);
  });
}

main().catch(async (err) => {
  console.error(err);
  await pool.end();
  process.exit(1);
});
