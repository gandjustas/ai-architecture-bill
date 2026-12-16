import type { Pool } from 'pg';
import type { CartsRepository } from '../../contexts/orders/ports/cartRepository.js';
import type { CartItem } from '../../contexts/orders/domain/cart.js';
import type { TransactionHandle } from '../../shared/transaction.js';

export class PgCartsRepository implements CartsRepository {
  constructor(private readonly pool: Pool) {}

  private exec(tx?: TransactionHandle) {
    return tx ?? this.pool;
  }

  async get(userId: string, exec?: TransactionHandle): Promise<CartItem[]> {
    const res = await this.exec(exec).query<{ product_id: string; quantity: number }>(
      'SELECT product_id, quantity FROM cart_items WHERE user_id = $1 ORDER BY product_id',
      [userId],
    );
    return res.rows.map((r) => ({ productId: r.product_id, quantity: r.quantity }));
  }

  async add(userId: string, productId: string, quantity: number, exec?: TransactionHandle): Promise<void> {
    await this.exec(exec).query(
      `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id)
       DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity`,
      [userId, productId, quantity],
    );
  }

  async remove(userId: string, productId: string, exec?: TransactionHandle): Promise<void> {
    await this.exec(exec).query(
      'DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2',
      [userId, productId],
    );
  }

  async clear(userId: string, exec?: TransactionHandle): Promise<void> {
    await this.exec(exec).query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
  }
}
