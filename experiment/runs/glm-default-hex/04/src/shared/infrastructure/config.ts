export interface AppConfig {
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  adminEmails: readonly string[];
  managerEmails: readonly string[];
  supportEmails: readonly string[];
}

function parseEmailList(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter((email) => email.length > 0);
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

  const adminEmails = parseEmailList(env.ADMIN_EMAILS);
  const managerEmails = parseEmailList(env.MANAGER_EMAILS);
  const supportEmails = parseEmailList(env.SUPPORT_EMAILS);

  return { port, databaseUrl, jwtSecret, adminEmails, managerEmails, supportEmails };
}
