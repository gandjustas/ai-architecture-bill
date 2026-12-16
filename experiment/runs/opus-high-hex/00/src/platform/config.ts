export interface AppConfig {
  readonly port: number;
  readonly databaseUrl: string;
  readonly tokenSecret: string;
  readonly tokenTtlSeconds: number;
  readonly admin: { readonly email: string; readonly password: string } | null;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Environment variable ${name} is required`);
  return value;
}

function integer(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Environment variable ${name} must be a positive integer`);
  return value;
}

export function loadConfig(): AppConfig {
  const adminEmail = process.env.ADMIN_EMAIL;
  const adminPassword = process.env.ADMIN_PASSWORD;
  return {
    port: integer('PORT', 3000),
    databaseUrl: required('DATABASE_URL'),
    tokenSecret: required('AUTH_TOKEN_SECRET'),
    tokenTtlSeconds: integer('AUTH_TOKEN_TTL_SECONDS', 3600),
    admin: adminEmail && adminPassword ? { email: adminEmail, password: adminPassword } : null,
  };
}
