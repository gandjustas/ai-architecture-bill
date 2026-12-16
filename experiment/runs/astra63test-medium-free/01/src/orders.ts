import { Pool, PoolClient } from 'pg';
import { ApiError, transaction } from './db';
import type { Payment } from './payments';

type User = { id: number; role: 'admin' | 'customer' };
type Item = { productId: number; name: string; priceKopecks: number; quantity: number; stock: number };

export async function lockCart(db: PoolClient, userId: number) {
  // An empty cart has no rows to lock. Serialize all writes on the owner's row.
  await db.query('SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE', [userId]);
}

export async function cart(db: Pool | PoolClient, userId: number, lock = false) {
  const { rows } = await db.query<Item>(
    `SELECT p.id AS "productId", name, price_kopecks AS "priceKopecks", quantity, stock::float8 AS stock
     FROM products p JOIN cart_items c ON p.id=c.product_id
     WHERE user_id=$1 ORDER BY p.id ${lock ? 'FOR UPDATE OF p' : ''}`, [userId]);
  const totalKopecks = rows.reduce((sum, item) => sum + item.priceKopecks * item.quantity, 0);
  if (!Number.isSafeInteger(totalKopecks)) throw new ApiError(409, 'Слишком большая сумма корзины');
  return { items: rows, totalKopecks };
}

export async function orders(db: Pool | PoolClient, user: User, id?: number) {
  const { rows } = await db.query(
    `SELECT o.id, o.user_id AS "userId", status, total_kopecks AS "totalKopecks",
            created_at AS "createdAt", payment_method AS "paymentMethod",
            json_agg(json_build_object('productId',product_id,'name',name,
                     'priceKopecks',price_kopecks,'quantity',quantity) ORDER BY product_id) AS items
     FROM orders o JOIN order_items ON o.id=order_id
     WHERE ($1::int IS NULL OR o.user_id=$1) AND ($2::int IS NULL OR o.id=$2)
     GROUP BY o.id ORDER BY o.id DESC`, [user.role === 'admin' ? null : user.id, id ?? null]);
  if (id && !rows.length) throw new ApiError(404, 'Заказ не найден');
  // pg returns bigint as text. The schema limits totals to safe JS integers.
  for (const row of rows) row.totalKopecks = Number(row.totalKopecks);
  return id ? rows[0] : rows;
}

export function checkout(pool: Pool, user: User) {
  return transaction(pool, async db => {
    await lockCart(db, user.id);
    const { items, totalKopecks } = await cart(db, user.id, true);
    if (!items.length) throw new ApiError(409, 'Корзина пуста');
    if (items.some(item => item.quantity > item.stock)) throw new ApiError(409, 'Недостаточно товара');
    const { rows: [order] } = await db.query(
      'INSERT INTO orders(user_id,total_kopecks) VALUES ($1,$2) RETURNING id', [user.id, totalKopecks]);
    await db.query(
      `INSERT INTO order_items(order_id,product_id,name,price_kopecks,quantity)
       SELECT $1,product_id,name,price_kopecks,quantity FROM cart_items
       JOIN products ON products.id=product_id WHERE user_id=$2`, [order.id, user.id]);
    await adjustStock(db, order.id, -1);
    await db.query('DELETE FROM cart_items WHERE user_id=$1', [user.id]);
    return orders(db, user, order.id);
  });
}

async function adjustStock(db: PoolClient, id: number, direction: 1 | -1) {
  if (direction === 1) {
    // Lock in the same order as checkout to avoid deadlocks on overlapping orders.
    await db.query(`SELECT p.id FROM products p JOIN order_items i ON i.product_id=p.id
                    WHERE order_id=$1 ORDER BY p.id FOR UPDATE OF p`, [id]);
  }
  await db.query(`UPDATE products p SET stock=stock + $2::int * i.quantity
                  FROM order_items i WHERE i.product_id=p.id AND i.order_id=$1`, [id, direction]);
}

export function changeStatus(pool: Pool, user: User, id: number,
  action: { status: 'paid'; payment: Payment } | { status: 'cancelled' }) {
  return transaction(pool, async db => {
    const { rows: [order] } = await db.query(
      'SELECT * FROM orders WHERE id=$1 AND user_id=$2 FOR UPDATE', [id, user.id]);
    if (!order) throw new ApiError(404, 'Заказ не найден');
    if (order.status !== 'pending') throw new ApiError(409, 'Заказ уже оплачен или отменён');
    if (action.status === 'paid') {
      const accepted = await action.payment.pay(id, Number(order.total_kopecks));
      if (!accepted) throw new ApiError(402, 'Платёж отклонён');
    } else {
      await adjustStock(db, id, 1);
    }
    await db.query('UPDATE orders SET status=$1, payment_method=$2 WHERE id=$3',
      [action.status, action.status === 'paid' ? action.payment.method : null, id]);
    return orders(db, user, id);
  });
}
