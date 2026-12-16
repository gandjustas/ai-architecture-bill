import fs from 'node:fs';
import path from 'node:path';

/**
 * Loads variables from a local .env file (if present) without overriding
 * values already set in the process environment.
 */
export function loadEnv(): void {
  const file = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(file)) {
    process.loadEnvFile(file);
  }
}

export interface Config {
  databaseUrl: string;
  port: number;
  /** Base URL the service is reachable at (used for the PayPal sandbox approve link). */
  publicUrl: string;
  jwtSecret: string;
  jwtExpiresIn: string;
  adminEmail?: string;
  adminPassword?: string;
  /** Region of the bootstrap admin (ISO 3166-2, e.g. RU-MOW). */
  adminRegion?: string;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is required');
  }
  const jwtSecret = env.JWT_SECRET;
  if (!jwtSecret) {
    throw new Error('JWT_SECRET environment variable is required');
  }
  const port = Number(env.PORT ?? 4205);
  return {
    databaseUrl,
    port,
    publicUrl: (env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, ''),
    jwtSecret,
    jwtExpiresIn: env.JWT_EXPIRES_IN ?? '12h',
    adminEmail: env.ADMIN_EMAIL,
    adminPassword: env.ADMIN_PASSWORD,
    adminRegion: env.ADMIN_REGION?.trim().toUpperCase() || undefined,
  };
}
