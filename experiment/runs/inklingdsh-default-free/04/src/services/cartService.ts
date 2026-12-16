import { query } from '../db';
import { badRequest, notFound, conflict } from '../errors';
import { CartItem, Currency, Product } from '../types';

export interface CartLine extends CartItem {
  product: Product;
  /** line total in the product's currency (minor units) */
  line_total_kopecks: number;
}

function normalizeCartLine(row: any): CartLine {
  const quantity = Number(row.quantity);
  const product: Product = {
    id: row.p_id,
    name: row.name,
    description: row.description,
    price_kopecks: Number(row.price_kopecks),
    currency: row.p_currency as Currency,
    stock: Number(row.stock),
    created_at: row.p_created_at,
    updated_at: row.p_updated_at,
  };
  return {
    id: row.id,
    user_id: row.user_id,
    product_id: row.product_id,
    quantity,
    created_at: row.created_at,
    updated_at: row.updated_at,
    product,
    line_total_kopecks: product.price_kopecks * quantity,
  };
}

export interface CartView {
  items: CartLine[];
  total_items: number;
  /** line totals grouped by currency, in minor units */
  total_by_currency: Record<string, number>;
}

export async function getCart(userId: number): Promise<CartView> {
  const { rows } = await query(
    `SELECT ci.id, ci.user_id, ci.product_id, ci.quantity, ci.created_at, ci.updated_at,
            p.id AS p_id, p.name, p.description, p.price_kopecks, p.currency AS p_currency, p.stock,
            p.created_at AS p_created_at, p.updated_at AS p_updated_at
     FROM cart_items ci
     JOIN products p ON p.id = ci.product_id
     WHERE ci.user_id = $1
     ORDER BY p.name ASC`,
    [userId]
  );
  const items = rows.map(normalizeCartLine);
  const totals: Record<string, number> = {};
  for (const item of items) {
    const currency = item.product.currency;
    totals[currency] = (totals[currency] ?? 0) + item.line_total_kopecks;
  }
  return {
    items,
    total_items: items.reduce((sum, i) => sum + i.quantity, 0),
    total_by_currency: totals,
  };
}

async function findProduct(productId: number): Promise<Product> {
  const { rows } = await query<Product>(
    'SELECT * FROM products WHERE id = $1',
    [productId]
  );
  if (rows.length === 0) throw notFound('Product not found');
  return {
    ...rows[0],
    price_kopecks: Number(rows[0].price_kopecks),
    stock: Number(rows[0].stock),
  };
}

export async function addItem(userId: number, productId: number, quantity: number): Promise<void> {
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw badRequest('quantity must be a positive integer');
  }
  const product = await findProduct(productId);
  const { rows } = await query<{ quantity: number }>(
    'SELECT quantity FROM cart_items WHERE user_id = $1 AND product_id = $2',
    [userId, productId]
  );
  const current = rows.length > 0 ? Number(rows[0].quantity) : 0;
  const next = current + quantity;
  if (next > product.stock) {
    throw conflict(`Only ${product.stock} unit(s) available for "${product.name}"`, {
      product_id: productId,
      available: product.stock,
      in_cart: current,
    });
  }
  await query(
    `INSERT INTO cart_items (user_id, product_id, quantity)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id, product_id)
     DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = now()`,
    [userId, productId, next]
  );
}

export async function setItemQuantity(userId: number, productId: number, quantity: number): Promise<void> {
  if (!Number.isInteger(quantity)) {
    throw badRequest('quantity must be an integer');
  }
  if (quantity <= 0) {
    await removeItem(userId, productId);
    return;
  }
  const product = await findProduct(productId);
  if (quantity > product.stock) {
    throw conflict(`Only ${product.stock} unit(s) available for "${product.name}"`, {
      product_id: productId,
      available: product.stock,
    });
  }
  await query(
    `INSERT INTO cart_items (user_id, product_id, quantity)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id, product_id)
     DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = now()`,
    [userId, productId, quantity]
  );
}

export async function removeItem(userId: number, productId: number): Promise<void> {
  await query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [userId, productId]);
}

export async function clearCart(userId: number): Promise<void> {
  await query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
}
