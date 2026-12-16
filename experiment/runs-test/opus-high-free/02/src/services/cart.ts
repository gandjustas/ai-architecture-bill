import type { Pool } from 'pg';
import { conflict, notFound } from '../errors';

export interface CartItem {
  productId: number;
  name: string;
  priceKopecks: number;
  quantity: number;
  available: number;
  subtotalKopecks: number;
}

export interface Cart {
  items: CartItem[];
  totalKopecks: number;
}

export async function getCart(pool: Pool, userId: number): Promise<Cart> {
  const { rows } = await pool.query<{
    product_id: number;
    name: string;
    price_kopecks: number;
    quantity: number;
    stock: number;
  }>(
    `SELECT c.product_id, p.name, p.price_kopecks, c.quantity, p.stock
     FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1
     ORDER BY c.added_at, c.product_id`,
    [userId],
  );
  const items = rows.map((r) => ({
    productId: r.product_id,
    name: r.name,
    priceKopecks: r.price_kopecks,
    quantity: r.quantity,
    available: r.stock,
    subtotalKopecks: r.price_kopecks * r.quantity,
  }));
  return { items, totalKopecks: items.reduce((s, i) => s + i.subtotalKopecks, 0) };
}

/**
 * Sets the quantity of a product in the cart (adds the line if missing).
 * Stock is checked here for early feedback; the authoritative check happens at checkout.
 */
export async function setCartItem(pool: Pool, userId: number, productId: number, quantity: number): Promise<void> {
  const { rows } = await pool.query<{ stock: number }>('SELECT stock FROM products WHERE id = $1', [productId]);
  if (rows.length === 0) throw notFound('Product not found');
  if (quantity > rows[0].stock) {
    throw conflict('insufficient_stock', 'Not enough stock for this product', {
      productId,
      requested: quantity,
      available: rows[0].stock,
    });
  }
  await pool.query(
    `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
    [userId, productId, quantity],
  );
}

export async function removeCartItem(pool: Pool, userId: number, productId: number): Promise<boolean> {
  const r = await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [userId, productId]);
  return (r.rowCount ?? 0) > 0;
}

export async function clearCart(pool: Pool, userId: number): Promise<void> {
  await pool.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
}
