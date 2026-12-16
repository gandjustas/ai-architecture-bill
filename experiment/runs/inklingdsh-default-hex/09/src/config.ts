export interface AppConfig {
  readonly databaseUrl: string;
  readonly port: number;
  readonly authSecret: string;
  readonly tokenTtlSeconds: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required (see .env.example)');
  }
  const port = Number(env.PORT ?? '3000');
  if (!Number.isInteger(port) || port <= 0) throw new Error('PORT must be a positive integer');
  const authSecret = env.AUTH_SECRET ?? 'change-me-in-production';
  const tokenTtlSeconds = Number(env.TOKEN_TTL_SECONDS ?? '86400');
  return { databaseUrl, port, authSecret, tokenTtlSeconds };
}
