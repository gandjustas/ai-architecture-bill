export interface AppConfig {
  readonly port: number;
  readonly databaseUrl: string;
  readonly tokenSecret: string;
  readonly tokenTtlSeconds: number;
  /** Учётная запись администратора; region (ADMIN_REGION) — регион, заказы которого он видит. */
  readonly admin: { readonly email: string; readonly password: string; readonly region: string | null } | null;
  /** Публичный адрес сервиса (нужен для ссылок заглушки PayPal). */
  readonly publicBaseUrl: string;
  /** Адреса фронтенда магазина, куда PayPal возвращает покупателя. */
  readonly paypal: { readonly returnUrl: string; readonly cancelUrl: string };
}

function url(name: string, fallback: string): string {
  const value = process.env[name] || fallback;
  try {
    new URL(value);
  } catch {
    throw new Error(`Environment variable ${name} must be an absolute URL`);
  }
  return value.replace(/\/+$/, '');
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
  const port = integer('PORT', 3000);
  return {
    port,
    databaseUrl: required('DATABASE_URL'),
    tokenSecret: required('AUTH_TOKEN_SECRET'),
    tokenTtlSeconds: integer('AUTH_TOKEN_TTL_SECONDS', 3600),
    admin:
      adminEmail && adminPassword
        ? { email: adminEmail, password: adminPassword, region: process.env.ADMIN_REGION || null }
        : null,
    publicBaseUrl: url('PUBLIC_BASE_URL', `http://localhost:${port}`),
    paypal: {
      returnUrl: url('PAYPAL_RETURN_URL', 'http://localhost:5173/checkout/paypal/return'),
      cancelUrl: url('PAYPAL_CANCEL_URL', 'http://localhost:5173/checkout/paypal/cancel'),
    },
  };
}
