import { loadDotEnv } from '../shared/infrastructure/env';

export interface AppConfig {
  databaseUrl: string;
  port: number;
  tokenSecret: string;
  admin: { email: string; password: string } | null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  loadDotEnv();
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is required');
  }
  return {
    databaseUrl,
    port: Number(env.PORT ?? 4206),
    tokenSecret: env.TOKEN_SECRET ?? 'dev-secret-change-me',
    admin: env.ADMIN_EMAIL && env.ADMIN_PASSWORD ? { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD } : null,
  };
}
