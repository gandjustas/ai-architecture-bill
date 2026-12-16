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

const port = intFromEnv('PORT', 3000);
const publicBaseUrl = (process.env.PUBLIC_BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '');

export const config = {
  port,
  /** Externally reachable URL of this service (used for the PayPal stub approval page). */
  publicBaseUrl,
  /** Where PayPal sends the buyer after approving / cancelling (normally the shop frontend). */
  paypalReturnUrl: process.env.PAYPAL_RETURN_URL || undefined,
  paypalCancelUrl: process.env.PAYPAL_CANCEL_URL || undefined,
  databaseUrl: required('DATABASE_URL'),
  jwtSecret,
  jwtTtlSeconds: intFromEnv('JWT_TTL_SECONDS', 3600),
  bcryptRounds: intFromEnv('BCRYPT_ROUNDS', 12),
} as const;
