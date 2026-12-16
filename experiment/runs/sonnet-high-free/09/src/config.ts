import 'dotenv/config';

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Не задана обязательная переменная окружения ${name}`);
  }
  return value;
}

const jwtSecret = required('JWT_SECRET');
if (jwtSecret.length < 16) {
  throw new Error('JWT_SECRET должен быть не короче 16 символов');
}

const port = Number(process.env.PORT ?? 3000);

export const config = {
  port,
  isProduction: process.env.NODE_ENV === 'production',
  // Базовый URL сервиса: на него указывает approve-ссылка заглушки PayPal.
  publicBaseUrl: (process.env.PUBLIC_BASE_URL ?? `http://localhost:${port}`).replace(/\/+$/, ''),
  databaseUrl: required('DATABASE_URL'),
  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '1h',
  adminEmail: process.env.ADMIN_EMAIL?.trim().toLowerCase() || undefined,
  adminPassword: process.env.ADMIN_PASSWORD || undefined,
  // Регион администратора: без региона администратор не видит ни одного заказа.
  adminRegion: process.env.ADMIN_REGION?.trim() || undefined,
};
