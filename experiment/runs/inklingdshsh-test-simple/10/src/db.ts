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
      role text not null default 'buyer' check (role in ('buyer','admin','manager','support')),
      region text not null default '',
      token text unique,
      created_at timestamptz not null default now()
    );
    create table if not exists products (
      id serial primary key,
      name text not null,
      price_cents integer not null check (price_cents >= 0),
      stock integer not null default 0 check (stock >= 0),
      currency text not null default 'RUB' check (currency in ('RUB','USD','EUR'))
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
      status text not null default 'pending',
      total_cents integer not null,
      currency text not null default 'RUB',
      delivery_region text,
      discount_cents integer not null default 0,
      discount_code text check (currency in ('RUB','USD','EUR')),
      payment_method text,
      transaction_code text,
      created_at timestamptz not null default now(),
      paid_at timestamptz,
      delivered_at timestamptz,
      cancelled_at timestamptz,
      refunded_at timestamptz,
      refund_code text,
      assembly_started boolean not null default false,
      cancel_reason text
    );
    create table if not exists order_items (
      id serial primary key,
      order_id integer not null references orders(id) on delete cascade,
      product_id integer not null references products(id),
      qty integer not null check (qty > 0),
      price_cents integer not null
    );
    create table if not exists payments (
      id serial primary key,
      order_id integer not null references orders(id) on delete cascade,
      method text not null check (method in ('card','paypal')),
      status text not null default 'success' check (status in ('success','refunded')),
      amount_cents integer not null check (amount_cents > 0),
      currency text not null,
      transaction_code text,
      created_at timestamptz not null default now(),
      refunded_at timestamptz,
      refund_code text,
      refunded_cents integer not null default 0
    );
    create table if not exists refunds (
      id serial primary key,
      order_id integer not null references orders(id) on delete cascade,
      amount_cents integer not null check (amount_cents > 0),
      currency text not null,
      reason text,
      code text,
      created_at timestamptz not null default now()
    );
    create table if not exists refund_items (
      id serial primary key,
      refund_id integer not null references refunds(id) on delete cascade,
      product_id integer not null references products(id),
      qty integer not null check (qty > 0)
    );
    create table if not exists notifications (
      id serial primary key,
      order_id integer references orders(id),
      email text not null,
      subject text not null,
      body text not null,
      created_at timestamptz not null default now()
    );
  `);

  // Миграции для существующих баз (идемпотентные).
  await pool.query(`
    alter table products add column if not exists currency text not null default 'RUB';
    alter table users add column if not exists region text not null default '';
    alter table orders add column if not exists delivery_region text;
    alter table orders add column if not exists currency text not null default 'RUB';
    alter table products drop constraint if exists products_currency_check;
    alter table products add constraint products_currency_check
      check (currency in ('RUB','USD','EUR'));
    alter table orders drop constraint if exists orders_currency_check;
    alter table orders add constraint orders_currency_check
      check (currency in ('RUB','USD','EUR'));
    alter table users drop constraint if exists users_role_check;
    alter table users add constraint users_role_check check (role in ('buyer','admin','manager','support'));
    create table if not exists payments (
      id serial primary key,
      order_id integer not null references orders(id) on delete cascade,
      method text not null check (method in ('card','paypal')),
      status text not null default 'success' check (status in ('success','refunded')),
      amount_cents integer not null check (amount_cents > 0),
      currency text not null,
      transaction_code text,
      created_at timestamptz not null default now(),
      refunded_at timestamptz,
      refund_code text
    );
    alter table payments add column if not exists refunded_cents integer not null default 0;
    create table if not exists refunds (
      id serial primary key,
      order_id integer not null references orders(id) on delete cascade,
      amount_cents integer not null check (amount_cents > 0),
      currency text not null,
      reason text,
      code text,
      created_at timestamptz not null default now()
    );
    create table if not exists refund_items (
      id serial primary key,
      refund_id integer not null references refunds(id) on delete cascade,
      product_id integer not null references products(id),
      qty integer not null check (qty > 0)
    );
    alter table orders add column if not exists discount_cents integer not null default 0;
    alter table orders add column if not exists discount_code text;
    alter table orders add column if not exists assembly_started boolean not null default false;

    alter table orders add column if not exists cancel_reason text;

    alter table orders add column if not exists payment_method text;
    alter table orders add column if not exists transaction_code text;
    alter table orders add column if not exists delivered_at timestamptz;
    alter table orders add column if not exists refunded_at timestamptz;
    alter table orders add column if not exists refund_code text;
    alter table orders drop constraint if exists orders_status_check;
    alter table orders add constraint orders_status_check
      check (status in ('pending','paid','delivered','cancelled'));
  `);
}
