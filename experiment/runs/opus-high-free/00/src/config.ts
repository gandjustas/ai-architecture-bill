function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Environment variable ${name} is required`);
  }
  return value;
}

function intFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Environment variable ${name} must be a positive integer`);
  }
  return value;
}

const jwtSecret = required('JWT_SECRET');
if (jwtSecret.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters long');
}

export const config = {
  port: intFromEnv('PORT', 3000),
  databaseUrl: required('DATABASE_URL'),
  jwtSecret,
  jwtTtlSeconds: intFromEnv('JWT_TTL_SECONDS', 3600),
  bcryptRounds: intFromEnv('BCRYPT_ROUNDS', 12),
} as const;
