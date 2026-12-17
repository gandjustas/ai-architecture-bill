import 'dotenv/config';
import { getPool, closePool } from '../infrastructure/db/pool';
import { runMigrations } from '../infrastructure/db/migrate';
import { PgUserRepository } from '../infrastructure/postgres/user-repository';
import { PgProductRepository } from '../infrastructure/postgres/product-repository';
import { ScryptPasswordHasher } from '../infrastructure/auth/scrypt-password-hasher';
import { User } from '../contexts/users/domain/user';
import { Product } from '../contexts/catalog/domain/product';
import { randomId } from '../shared/ids';

/**
 * Скрипт начального наполнения: создаёт администратора и несколько товаров.
 * Запуск: npm run seed
 */
async function seed(): Promise<void> {
  await runMigrations();

  const pool = getPool();
  const users = new PgUserRepository(pool);
  const products = new PgProductRepository(pool);
  const hasher = new ScryptPasswordHasher();

  // Администратор по умолчанию (пароль можно изменить в .env: SEED_ADMIN_PASSWORD).
  // Регион задаётся через SEED_ADMIN_REGION (по умолчанию msk).
  const adminEmail = process.env.SEED_ADMIN_EMAIL ?? 'admin@shop.local';
  const adminPassword = process.env.SEED_ADMIN_PASSWORD ?? 'admin-password-123';
  const adminRegion = process.env.SEED_ADMIN_REGION ?? 'msk';
  if (!(await users.findByEmail(adminEmail))) {
    const admin = User.create({
      id: randomId(),
      email: adminEmail,
      name: 'Администратор',
      passwordHash: await hasher.hash(adminPassword),
      role: 'admin',
      region: adminRegion,
    });
    await users.save(admin);
    console.log(`Создан администратор: ${adminEmail} / ${adminPassword} (регион ${adminRegion})`);
  } else {
    console.log('Администратор уже существует');
  }

  // Демо-пользователи с ролями manager и support (разные регионы для демонстрации видимости).
  const staffDefaults = [
    { email: 'manager@shop.local', name: 'Менеджер', password: 'manager-password-123', role: 'manager' as const, region: 'msk' },
    { email: 'support@shop.local', name: 'Поддержка', password: 'support-password-123', role: 'support' as const, region: 'spb' },
  ];
  for (const staff of staffDefaults) {
    if (await users.findByEmail(staff.email)) {
      console.log(`${staff.role} уже существует: ${staff.email}`);
      continue;
    }
    const user = User.create({
      id: randomId(),
      email: staff.email,
      name: staff.name,
      passwordHash: await hasher.hash(staff.password),
      role: staff.role,
      region: staff.region,
    });
    await users.save(user);
    console.log(`Создан пользователь (${staff.role}, регион ${staff.region}): ${staff.email} / ${staff.password}`);
  }

  // Демо-товары (основная валюта RUB, плюс один товар в USD для демонстрации).
  const demoProducts = [
    { name: 'Клавиатура механическая', priceKopecks: 899000, stock: 25, currency: 'RUB' as const },
    { name: 'Мышь беспроводная', priceKopecks: 249900, stock: 60, currency: 'RUB' as const },
    { name: 'Монитор 27"', priceKopecks: 2599000, stock: 10, currency: 'RUB' as const },
    { name: 'Наушники накладные', priceKopecks: 499900, stock: 40, currency: 'RUB' as const },
    { name: 'USB-C кабель', priceKopecks: 1999, stock: 100, currency: 'USD' as const },
  ];
  for (const item of demoProducts) {
    const existing = (await products.findAll()).find((p) => p.name === item.name);
    if (existing) continue;
    const product = Product.create({
      id: randomId(),
      name: item.name,
      priceKopecks: item.priceKopecks,
      stock: item.stock,
      currency: item.currency,
    });
    await products.save(product);
    console.log(`Создан товар: ${item.name}`);
  }

  await closePool();
  console.log('Seed завершён');
}

seed().catch((err) => {
  console.error('Ошибка seed:', err);
  process.exit(1);
});
