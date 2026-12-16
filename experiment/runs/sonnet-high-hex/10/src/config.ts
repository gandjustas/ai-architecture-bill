export interface Config {
  port: number;
  databaseUrl: string;
  authSecret: string;
  tokenTtlSeconds: number;
  adminEmail?: string;
  adminPassword?: string;
  /** Регион первого администратора (обязателен, если задан администратор). */
  adminRegion?: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');

  const authSecret = env.AUTH_SECRET;
  if (!authSecret || authSecret.length < 16) throw new Error('AUTH_SECRET is required (at least 16 characters)');

  if (env.ADMIN_EMAIL && env.ADMIN_PASSWORD && !env.ADMIN_REGION) {
    throw new Error('ADMIN_REGION is required when ADMIN_EMAIL and ADMIN_PASSWORD are set (staff must have a region)');
  }

  return {
    port: Number(env.PORT ?? 3000),
    databaseUrl,
    authSecret,
    tokenTtlSeconds: Number(env.TOKEN_TTL_SECONDS ?? 86400),
    adminEmail: env.ADMIN_EMAIL,
    adminPassword: env.ADMIN_PASSWORD,
    adminRegion: env.ADMIN_REGION,
  };
}
