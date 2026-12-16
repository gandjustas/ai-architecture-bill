import { PoolClient } from 'pg';
import { query, withTransaction } from '../../db';
import { conflict, notFound } from '../../errors';
import type { Currency } from '../../types';

export interface CartItemView {
  productId: number;
  name: string;
  /** Unit price in minor currency units (kopecks/cents). */
  price: number;
  currency: Currency;
  quantity: number;
  /** price * quantity in the item's currency. */
  lineTotal: number;
}

export interface CartView {
  items: CartItemView[];
  /**
   * Sum of all line totals when every item shares one currency
   * (in that currency's minor units); `null` when the cart mixes currencies.
   */
  total: number | null;
  /** Sum of line totals grouped by currency (minor units). */
  totalsByCurrency: Record<string, number>;
}

interface CartItemRow {
  product_id: number;
  name: string;
  price: number;
  currency: Currency;
  quantity: number;
}

function mapCart(rows: CartItemRow[]): CartView {
  const items: CartItemView[] = rows.map((row) => ({
    productId: row.product_id,
    name: row.name,
    price: row.price,
    currency: row.currency,
    quantity: row.quantity,
    lineTotal: row.price * row.quantity,
  }));
  const totalsByCurrency: Record<string, number> = {};
  for (const item of items) {
    totalsByCurrency[item.currency] = (totalsByCurrency[item.currency] ?? 0) + item.lineTotal;
  }
  const currencies = Object.keys(totalsByCurrency);
  // An empty cart and a single-currency cart both have a well-defined total;
  // only a mixed cart has none.
  const total = currencies.length === 1 ? totalsByCurrency[currencies[0]] : currencies.length === 0 ? 0 : null;
  return { items, total, totalsByCurrency };
}

async function ensureCart(client: PoolClient, userId: number): Promise<number> {
  const { rows } = await client.query<{ id: number }>(
    `INSERT INTO carts (user_id) VALUES ($1)
     ON CONFLICT (user_id) DO NOTHING
     RETURNING id`,
    [userId],
  );
  if (rows[0]) {
    return rows[0].id;
  }
  const existing = await client.query<{ id: number }>('SELECT id FROM carts WHERE user_id = $1', [userId]);
  return existing.rows[0].id;
}

export async function getCart(userId: number): Promise<CartView> {
  const { rows } = await query<CartItemRow>(
    `SELECT ci.product_id, ci.quantity, p.name, p.price, p.currency
     FROM cart_items ci
     JOIN products p ON p.id = ci.product_id
     WHERE ci.cart_id = (SELECT id FROM carts WHERE user_id = $1)
     ORDER BY ci.product_id`,
    [userId],
  );
  return mapCart(rows);
}

export async function addItem(userId: number, productId: number, quantity: number): Promise<CartView> {
  await withTransaction(async (client) => {
    const cartId = await ensureCart(client, userId);

    // Lock the product row so concurrent add/checkout cannot oversell.
    const product = await client.query<{ name: string; stock: number }>(
      'SELECT name, stock FROM products WHERE id = $1 FOR UPDATE',
      [productId],
    );
    if (product.rowCount === 0) {
      throw notFound('Product not found');
    }

    const current = await client.query<{ quantity: number }>(
      'SELECT quantity FROM cart_items WHERE cart_id = $1 AND product_id = $2',
      [cartId, productId],
    );
    const newQuantity = (current.rows[0]?.quantity ?? 0) + quantity;
    if (newQuantity > product.rows[0].stock) {
      throw conflict(
        `Not enough stock for product "${product.rows[0].name}": requested ${newQuantity}, available ${product.rows[0].stock}`,
      );
    }

    await client.query(
      `INSERT INTO cart_items (cart_id, product_id, quantity)
       VALUES ($1, $2, $3)
       ON CONFLICT (cart_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [cartId, productId, newQuantity],
    );
  });
  return getCart(userId);
}

export async function setItemQuantity(userId: number, productId: number, quantity: number): Promise<CartView> {
  await withTransaction(async (client) => {
    const cartId = await ensureCart(client, userId);

    const item = await client.query<{ id: number }>(
      'SELECT id FROM cart_items WHERE cart_id = $1 AND product_id = $2',
      [cartId, productId],
    );
    if (!item.rows[0]) {
      throw notFound('Product is not in the cart');
    }

    const product = await client.query<{ name: string; stock: number }>(
      'SELECT name, stock FROM products WHERE id = $1 FOR UPDATE',
      [productId],
    );
    if (product.rowCount === 0) {
      throw notFound('Product not found');
    }
    if (quantity > product.rows[0].stock) {
      throw conflict(
        `Not enough stock for product "${product.rows[0].name}": requested ${quantity}, available ${product.rows[0].stock}`,
      );
    }

    await client.query('UPDATE cart_items SET quantity = $1 WHERE id = $2', [quantity, item.rows[0].id]);
  });
  return getCart(userId);
}

export async function removeItem(userId: number, productId: number): Promise<void> {
  const result = await query(
    `DELETE FROM cart_items
     WHERE cart_id = (SELECT id FROM carts WHERE user_id = $1) AND product_id = $2`,
    [userId, productId],
  );
  if ((result.rowCount ?? 0) === 0) {
    throw notFound('Product is not in the cart');
  }
}

export async function clearCart(userId: number): Promise<void> {
  await query('DELETE FROM cart_items WHERE cart_id = (SELECT id FROM carts WHERE user_id = $1)', [userId]);
}
