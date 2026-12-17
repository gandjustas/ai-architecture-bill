import { app } from './server';
import { initDb } from './db';

async function main() {
  await initDb();
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, () => {
    console.log(`shop service listening on port ${port}`);
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});