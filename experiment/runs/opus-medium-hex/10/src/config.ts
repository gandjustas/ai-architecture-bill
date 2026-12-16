export interface AppConfig {
  port: number;
  databaseUrl: string;
  authSecret: string;
  tokenTtlSeconds: number;
  /** Публичный адрес сервиса — для ссылок возврата из PayPal. */
  publicBaseUrl: string;
  /** Первый администратор; ADMIN_REGION — его регион (по умолчанию MOW). */
  admin: { email: string; password: string; region: string } | null;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Не задана переменная окружения ${name}`);
  }
  return value;
}

export function loadConfig(): AppConfig {
  const adminEmail = process.env.ADMIN_EMAIL;
  const adminPassword = process.env.ADMIN_PASSWORD;
  return {
    port: Number(process.env.PORT ?? 3000),
    databaseUrl: required('DATABASE_URL'),
    authSecret: required('AUTH_SECRET'),
    tokenTtlSeconds: Number(process.env.TOKEN_TTL_SECONDS ?? 86400),
    publicBaseUrl: (process.env.PUBLIC_BASE_URL ?? `http://localhost:${process.env.PORT ?? 3000}`).replace(/\/+$/, ''),
    admin:
      adminEmail && adminPassword
        ? { email: adminEmail, password: adminPassword, region: process.env.ADMIN_REGION ?? 'MOW' }
        : null,
  };
}
