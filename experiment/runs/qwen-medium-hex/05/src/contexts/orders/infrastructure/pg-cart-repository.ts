import { Pool } from 'pg';
import { Cart } from '../domain/cart';
import { CartRepository } from '../application/ports/cart-repository';

type CartItemRow = {
  product_id: string;
  quantity: number;
};

export class PgCartRepository implements CartRepository {
  constructor(private readonly pool: Pool) {}

  async get(userId: string): Promise<Cart> {
    const { rows } = await this.pool.query<CartItemRow>(
      'SELECT product_id, quantity FROM cart_items WHERE user_id = $1',
      [userId]
    );
    return {
      userId,
      items: rows.map((row) => ({ productId: row.product_id, quantity: row.quantity })),
    };
  }

  async save(cart: Cart): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM cart_items WHERE user_id = $1', [cart.userId]);
      for (const item of cart.items) {
        await client.query(
          'INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)',
          [cart.userId, item.productId, item.quantity]
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async clear(userId: string): Promise<void> {
    await this.pool.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
  }
}
