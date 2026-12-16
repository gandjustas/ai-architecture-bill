import { createPool } from '../shared/infrastructure/db';
import { buildApp, migrate } from './compose';

async function main() {
  const pool = createPool();
  await migrate(pool);
  const { app, registerUser } = buildApp({ pool, tokenSecret: process.env.TOKEN_SECRET ?? 'dev-secret-change-me' });
  // optional bootstrap of the first administrator
  const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
  if (ADMIN_EMAIL && ADMIN_PASSWORD) {
    await registerUser.execute({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD, role: 'admin', region: process.env.ADMIN_REGION ?? 'default' })
      .catch((e) => { if (e.code !== 'email_taken') throw e; });
  }
  const port = Number(process.env.PORT ?? 3000);
  app.listen(port, () => console.log(`listening on ${port}`));
}
main().catch((e) => { console.error(e); process.exit(1); });
