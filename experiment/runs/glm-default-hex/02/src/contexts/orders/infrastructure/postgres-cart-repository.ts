import { Pool } from 'pg';
import { Cart } from '../../domain/cart';
import { CartRepository } from '../../domain/cart-repository';

interface CartItemRow {
  product_id: string;
  quantity: number;
}

/** Adapter: PostgreSQL implementation of the CartRepository port. */
export class PostgresCartRepository implements CartRepository {
  constructor(private readonly pool: Pool) {}

  async find(userId: string): Promise<Cart | null> {
    const result = await this.pool.query<CartItemRow>(
      'SELECT product_id, quantity FROM orders.cart_items WHERE user_id = $1 ORDER BY product_id',
      [userId],
    );
    if (result.rows.length === 0) {
      return null;
    }
    return Cart.rehydrate(
      userId,
      result.rows.map((row) => ({ productId: row.product_id, quantity: Number(row.quantity) })),
    );
  }

  async save(cart: Cart): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM orders.cart_items WHERE user_id = $1', [cart.userId]);
      for (const item of cart.items) {
        await client.query(
          'INSERT INTO orders.cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)',
          [cart.userId, item.productId, item.quantity],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async delete(userId: string): Promise<void> {
    await this.pool.query('DELETE FROM orders.cart_items WHERE user_id = $1', [userId]);
  }
}
