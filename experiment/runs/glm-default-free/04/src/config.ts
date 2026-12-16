import 'dotenv/config';

function envString(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) {
    throw new Error(`Не задана обязательная переменная окружения ${name}`);
  }
  return value;
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = Number.parseInt(raw, 10);
  if (Number.isNaN(value)) throw new Error(`Переменная ${name} должна быть целым числом`);
  return value;
}

export const config = {
  port: envInt('PORT', 3000),
  jwtSecret: envString('JWT_SECRET', 'dev-secret-change-me'),
  jwtExpiresIn: envString('JWT_EXPIRES_IN', '7d'),
  db: {
    host: envString('PGHOST', 'localhost'),
    port: envInt('PGPORT', 5432),
    database: envString('PGDATABASE', 'shop_orders'),
    user: envString('PGUSER', 'postgres'),
    password: envString('PGPASSWORD', 'postgres'),
  },
};
