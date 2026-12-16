export interface AppConfig {
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  adminEmails: readonly string[];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('Environment variable DATABASE_URL is required');
  }

  const jwtSecret = env.JWT_SECRET;
  if (!jwtSecret || jwtSecret.length < 16) {
    throw new Error('Environment variable JWT_SECRET is required (at least 16 characters)');
  }

  const port = Number.parseInt(env.PORT ?? '3000', 10);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error('Environment variable PORT must be a valid TCP port');
  }

  const adminEmails = (env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter((email) => email.length > 0);

  return { port, databaseUrl, jwtSecret, adminEmails };
}
