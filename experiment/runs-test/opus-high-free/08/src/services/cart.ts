import type { Pool } from 'pg';
import { withTransaction } from '../db';
import { conflict, notFound } from '../errors';
import type { Currency } from '../money';
import { type OrderPricing, normalizePromoCode, priceOrder } from './pricing';

export interface CartItem {
  productId: number;
  name: string;
  priceMinor: number;
  currency: Currency;
  quantity: number;
  available: number;
  subtotalMinor: number;
}

export interface Cart {
  items: CartItem[];
  /**
   * The cart's currency (that of its products); null when the cart is empty, or when it
   * holds several currencies because an admin changed a product's currency afterwards.
   */
  currency: Currency | null;
  /** Σ price × quantity in minor units of `currency` (before discount); null when mixed. */
  totalMinor: number | null;
  /**
   * What checkout would charge: subtotal, discount and total after discount (with the
   * promo code passed to GET /cart?promoCode=...). Null for an empty or mixed cart.
   */
  pricing: OrderPricing | null;
}

export async function getCart(pool: Pool, userId: number, promoCode?: string | null): Promise<Cart> {
  normalizePromoCode(promoCode);
  const { rows } = await pool.query<{
    product_id: number;
    name: string;
    price_minor: number;
    currency: Currency;
    quantity: number;
    stock: number;
  }>(
    `SELECT c.product_id, p.name, p.price_minor, p.currency, c.quantity, p.stock
     FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1
     ORDER BY c.added_at, c.product_id`,
    [userId],
  );
  const items = rows.map((r) => ({
    productId: r.product_id,
    name: r.name,
    priceMinor: r.price_minor,
    currency: r.currency,
    quantity: r.quantity,
    available: r.stock,
    subtotalMinor: r.price_minor * r.quantity,
  }));
  const currencies = new Set(items.map((i) => i.currency));
  if (currencies.size > 1) {
    return { items, currency: null, totalMinor: null, pricing: null };
  }
  const currency = items[0]?.currency ?? null;
  const totalMinor = items.reduce((s, i) => s + i.subtotalMinor, 0);
  return {
    items,
    currency,
    totalMinor,
    pricing: currency ? priceOrder(totalMinor, currency, promoCode) : null,
  };
}

/**
 * Sets the quantity of a product in the cart (adds the line if missing). A cart holds
 * products of one currency only, because an order cannot mix currencies.
 * Stock and currency are checked here for early feedback; checkout checks them again.
 */
export async function setCartItem(pool: Pool, userId: number, productId: number, quantity: number): Promise<void> {
  await withTransaction(pool, async (client) => {
    // Serialize cart changes of one user so two concurrent adds cannot mix currencies.
    await client.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]);

    const { rows } = await client.query<{ stock: number; currency: Currency }>(
      'SELECT stock, currency FROM products WHERE id = $1',
      [productId],
    );
    if (rows.length === 0) throw notFound('Product not found');
    const product = rows[0];

    const { rows: others } = await client.query<{ currency: Currency }>(
      `SELECT DISTINCT p.currency FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = $1 AND c.product_id <> $2`,
      [userId, productId],
    );
    const foreign = others.find((o) => o.currency !== product.currency);
    if (foreign) {
      throw conflict('currency_mismatch', 'The cart already holds products in another currency', {
        cartCurrency: foreign.currency,
        productCurrency: product.currency,
      });
    }

    if (quantity > product.stock) {
      throw conflict('insufficient_stock', 'Not enough stock for this product', {
        productId,
        requested: quantity,
        available: product.stock,
      });
    }
    await client.query(
      `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [userId, productId, quantity],
    );
  });
}

export async function removeCartItem(pool: Pool, userId: number, productId: number): Promise<boolean> {
  const r = await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [userId, productId]);
  return (r.rowCount ?? 0) > 0;
}

export async function clearCart(pool: Pool, userId: number): Promise<void> {
  await pool.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
}
