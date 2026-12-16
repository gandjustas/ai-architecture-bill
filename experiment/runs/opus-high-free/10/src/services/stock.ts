import { PoolClient } from 'pg';

/**
 * Puts units back in stock. Products are locked in id order, the same order as in
 * checkout, so concurrent stock changes cannot deadlock.
 */
export async function restock(client: PoolClient, lines: { productId: number; quantity: number }[]): Promise<void> {
  const positive = lines.filter((l) => l.quantity > 0).sort((a, b) => a.productId - b.productId);
  if (positive.length === 0) return;
  const ids = positive.map((l) => l.productId);
  await client.query('SELECT id FROM products WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE', [ids]);
  await client.query(
    `UPDATE products p
        SET stock = p.stock + v.quantity, updated_at = now()
       FROM unnest($1::bigint[], $2::int[]) AS v(product_id, quantity)
      WHERE p.id = v.product_id`,
    [ids, positive.map((l) => l.quantity)],
  );
}

/** Returns the not yet returned units of an order to stock (on cancellation). */
export async function restockOrderRemainder(client: PoolClient, orderId: number): Promise<void> {
  const { rows } = await client.query<{ productId: number; quantity: number }>(
    `SELECT product_id AS "productId", quantity - returned_quantity AS quantity
       FROM order_items
      WHERE order_id = $1 AND quantity > returned_quantity`,
    [orderId],
  );
  await restock(client, rows);
}
