import { afterAll, afterEach, beforeAll } from 'vitest';
import { runMigrations } from '../src/db/migrate';
import { closePool, query } from '../src/db';

// Shared test infrastructure for every test file:
// - make sure the schema exists;
// - give each test a clean database;
// - close the pg pool when the file is done.

beforeAll(async () => {
  await runMigrations();
});

afterEach(async () => {
  await query(
    'TRUNCATE users, products, carts, cart_items, orders, order_items, payments, refunds, refund_items, notifications RESTART IDENTITY CASCADE',
  );
});

afterAll(async () => {
  await closePool();
});
