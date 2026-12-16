export interface Config {
  port: number;
  databaseUrl: string;
  authSecret: string;
  tokenTtlSeconds: number;
  adminEmail?: string;
  adminPassword?: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');

  const authSecret = env.AUTH_SECRET;
  if (!authSecret || authSecret.length < 16) throw new Error('AUTH_SECRET is required (at least 16 characters)');

  return {
    port: Number(env.PORT ?? 3000),
    databaseUrl,
    authSecret,
    tokenTtlSeconds: Number(env.TOKEN_TTL_SECONDS ?? 86400),
    adminEmail: env.ADMIN_EMAIL,
    adminPassword: env.ADMIN_PASSWORD,
  };
}
