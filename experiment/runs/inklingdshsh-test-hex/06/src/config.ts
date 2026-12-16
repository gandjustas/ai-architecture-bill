export interface AppConfig {
  port: number;
  databaseUrl: string;
  authSecret: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required');
  }
  return {
    port: Number(env.PORT ?? 8080),
    databaseUrl,
    authSecret: env.AUTH_SECRET ?? 'dev-only-secret-change-me',
  };
}
