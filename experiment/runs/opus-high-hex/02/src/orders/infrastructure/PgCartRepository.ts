import type { SqlExecutor } from '../../platform/db/PgDatabase';
import { Cart } from '../domain/Cart';
import type { CartRepository } from '../domain/repositories';

interface CartItemRow {
  product_id: string;
  quantity: number;
}

/** save() перезаписывает корзину целиком; вызывается внутри транзакции use case. */
export class PgCartRepository implements CartRepository {
  constructor(private readonly db: SqlExecutor) {}

  async get(customerId: string): Promise<Cart> {
    const rows = await this.db.query<CartItemRow>(
      'SELECT product_id, quantity FROM orders.cart_items WHERE customer_id = $1 ORDER BY position',
      [customerId],
    );
    return Cart.restore(
      customerId,
      rows.map((row) => ({ productId: row.product_id, quantity: row.quantity })),
    );
  }

  async save(cart: Cart): Promise<void> {
    const items = cart.items;
    await this.db.query('DELETE FROM orders.cart_items WHERE customer_id = $1', [cart.customerId]);
    if (items.length === 0) return;
    await this.db.query(
      `INSERT INTO orders.cart_items (customer_id, product_id, quantity, position)
       SELECT $1::uuid, t.product_id, t.quantity, t.ord::int
         FROM unnest($2::uuid[], $3::int[]) WITH ORDINALITY AS t(product_id, quantity, ord)`,
      [cart.customerId, items.map((item) => item.productId), items.map((item) => item.quantity)],
    );
  }
}
