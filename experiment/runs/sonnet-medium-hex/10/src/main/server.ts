import { Pool } from 'pg';
import { ConflictError } from '../shared/domain/errors';
import { compose } from './compose';
import { migrate } from './migrate';

async function main() {
  const databaseUrl = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/shop';
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) throw new Error('JWT_SECRET не задан');

  const bootstrapPool = new Pool({ connectionString: databaseUrl });
  await migrate(bootstrapPool);
  await bootstrapPool.end();

  const { app, registerUser } = compose({ databaseUrl, jwtSecret });

  // Первый администратор создаётся из окружения (публичная регистрация даёт только роль customer).
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    try {
      await registerUser.execute({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD, role: 'admin',
        region: process.env.ADMIN_REGION ?? 'moscow' });
    } catch (e) { if (!(e instanceof ConflictError)) throw e; }
  }

  const port = Number(process.env.PORT ?? 3000);
  app.listen(port, () => console.log(`Сервис запущен на :${port}`));
}

main().catch(e => { console.error(e); process.exit(1); });
