import { loadDotEnv } from '../shared/infrastructure/env';

export interface AppConfig {
  databaseUrl: string;
  port: number;
  /** Внешний адрес сервиса — для ссылок, которые отдаются клиентам (страница подтверждения PayPal). */
  publicUrl: string;
  tokenSecret: string;
  /** Администратор, создаваемый при старте; region — его регион (ADMIN_REGION, по умолчанию RU-MOW). */
  admin: { email: string; password: string; region?: string } | null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  loadDotEnv();
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is required');
  }
  const port = Number(env.PORT ?? 4206);
  return {
    databaseUrl,
    port,
    publicUrl: env.PUBLIC_URL ?? `http://localhost:${port}`,
    tokenSecret: env.TOKEN_SECRET ?? 'dev-secret-change-me',
    admin:
      env.ADMIN_EMAIL && env.ADMIN_PASSWORD
        ? { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD, region: env.ADMIN_REGION ?? 'RU-MOW' }
        : null,
  };
}
