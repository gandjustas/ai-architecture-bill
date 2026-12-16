import type { Migration } from '../../shared/infrastructure/migrations';

export const usersMigrations: Migration[] = [
  {
    id: 'users_001_init',
    sql: `
      CREATE TABLE users (
        id uuid PRIMARY KEY,
        email text NOT NULL UNIQUE,
        name text NOT NULL,
        password_hash text NOT NULL,
        role text NOT NULL CHECK (role IN ('customer', 'admin')),
        created_at timestamptz NOT NULL
      );
    `,
  },
  {
    id: 'users_002_staff_roles',
    sql: `
      ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
      ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('customer', 'manager', 'support', 'admin'));
    `,
  },
];
