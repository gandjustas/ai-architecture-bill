import { Pool } from 'pg';
import { Cart, CartItem } from '../../../contexts/orders/domain/cart';
import { CartRepository } from '../../../contexts/orders/application/ports';

interface CartRow {
  user_id: string;
  items: CartItem[];
}

/**
 * Infrastructure: реализация порта CartRepository.
 * Позиции корзины хранятся как JSONB — это деталь хранения, домен о ней не знает.
 */
export class PgCartRepository implements CartRepository {
  constructor(private readonly pool: Pool) {}

  async findByUserId(userId: string): Promise<Cart> {
    const { rows } = await this.pool.query<CartRow>('SELECT * FROM carts WHERE user_id = $1', [
      userId,
    ]);
    if (!rows[0]) return Cart.empty(userId);
    return new Cart(userId, rows[0].items ?? []);
  }

  async save(cart: Cart): Promise<void> {
    await this.pool.query(
      `INSERT INTO carts (user_id, items)
       VALUES ($1, $2::jsonb)
       ON CONFLICT (user_id) DO UPDATE SET items = EXCLUDED.items`,
      [cart.userId, JSON.stringify(cart.toItems())]
    );
  }
}
