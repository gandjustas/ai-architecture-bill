import { createApp } from "./app";
import { migrate } from "./schema";
import { pool } from "./db";
import { config } from "./config";

async function main() {
  await migrate();
  const app = createApp();
  app.listen(config.port, () => {
    console.log(`shop-order-service listening on port ${config.port}`);
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

process.on("SIGINT", async () => {
  await pool.end();
  process.exit(0);
});
process.on("SIGTERM", async () => {
  await pool.end();
  process.exit(0);
});