import type { Migration } from '../../shared/infrastructure/migrations';

export const catalogMigrations: Migration[] = [
  {
    id: 'catalog_001_init',
    sql: `
      CREATE TABLE products (
        id uuid PRIMARY KEY,
        name text NOT NULL,
        description text NOT NULL DEFAULT '',
        price_kopecks bigint NOT NULL CHECK (price_kopecks >= 0),
        stock integer NOT NULL CHECK (stock >= 0),
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL
      );
    `,
  },
  {
    id: 'catalog_002_currency',
    sql: `
      -- Существующие цены были в рублях.
      ALTER TABLE products ADD COLUMN currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
      ALTER TABLE products ALTER COLUMN currency DROP DEFAULT;
    `,
  },
];
