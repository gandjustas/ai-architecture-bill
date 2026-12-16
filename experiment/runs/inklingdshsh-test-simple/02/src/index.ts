import { buildApp } from './app';
import { ensureSchema, pool } from './db';

async function main() {
  await ensureSchema();
  const port = Number(process.env.PORT || 3000);
  const app = buildApp();
  app.listen(port, () => {
    console.log(`shop listening on port ${port}`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

process.on('SIGINT', async () => {
  await pool.end();
  process.exit(0);
});
