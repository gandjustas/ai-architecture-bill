import { Pool } from 'pg';

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

export async function ensureSchema(): Promise<void> {
  await pool.query(`
    create table if not exists users (
      id serial primary key,
      email text unique not null,
      password_hash text not null,
      role text not null default 'buyer' check (role in ('buyer','admin')),
      token text unique,
      created_at timestamptz not null default now()
    );
    create table if not exists products (
      id serial primary key,
      name text not null,
      price_cents integer not null check (price_cents >= 0),
      stock integer not null default 0 check (stock >= 0)
    );
    create table if not exists cart_items (
      user_id integer not null references users(id) on delete cascade,
      product_id integer not null references products(id) on delete cascade,
      qty integer not null check (qty > 0),
      primary key (user_id, product_id)
    );
    create table if not exists orders (
      id serial primary key,
      user_id integer not null references users(id),
      status text not null default 'pending' check (status in ('pending','paid','cancelled')),
      total_cents integer not null,
      created_at timestamptz not null default now(),
      paid_at timestamptz,
      cancelled_at timestamptz
    );
    create table if not exists order_items (
      id serial primary key,
      order_id integer not null references orders(id) on delete cascade,
      product_id integer not null references products(id),
      qty integer not null check (qty > 0),
      price_cents integer not null
    );
  `);
}
