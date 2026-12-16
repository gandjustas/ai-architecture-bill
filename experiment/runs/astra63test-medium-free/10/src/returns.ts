import { PoolClient } from 'pg';
import { ApiError } from './db';
import { Currency } from './money';
import { Payment, refund } from './payments';

type Order = { id: number; currency: Currency; total_kopecks: string; discount_kopecks: string };
type Selection = { productId: number; quantity: number };
type Line = { product_id: number; quantity: number; returned_quantity: number; price_kopecks: number };
type Balance = { id: number; method: Payment['method']; available: string };

// Round the cumulative allocation, then subtract adjacent boundaries. Every
// interval has a stable value even when units are returned in separate calls.
function share(amount: number, offset: number, length: number, total: number) {
  const boundary = (end: number) =>
    (BigInt(amount) * BigInt(end) + BigInt(total) / 2n) / BigInt(total);
  return Number(boundary(offset + length) - boundary(offset));
}

export async function refundPayments(db: PoolClient, order: Order, reason: string,
  itemReturn?: { id: number; amount: number }) {
  const { rows } = await db.query<Balance>(
    `SELECT id,method,amount_kopecks-refunded AS available FROM payment_balances
     WHERE order_id=$1 AND amount_kopecks > refunded ORDER BY id`, [order.id]);
  const available = rows.reduce((sum, p) => sum + Number(p.available), 0);
  const amount = itemReturn?.amount ?? available;
  if (amount > available) throw new ApiError(409, 'Сумма возврата превышает остаток оплаты');
  let offset = 0;
  for (const payment of rows) {
    const balance = Number(payment.available);
    const minor = share(amount, offset, balance, available);
    offset += balance;
    if (!minor) continue;
    const reference = await refund(payment.method, payment.id, { minor, currency: order.currency }, reason, itemReturn?.id);
    await db.query(
      `INSERT INTO refunds(payment_id,provider,provider_ref,amount_kopecks,return_id)
       VALUES ($1,$2,$3,$4,$5)`, [payment.id, payment.method, reference, minor, itemReturn?.id ?? null]);
  }
  return amount;
}

// The caller locks the order before reading quantities or payment balances.
export async function returnItems(db: PoolClient, order: Order, userId: number, items: Selection[], reason: string) {
  const requested = new Map(items.map(i => [i.productId, i.quantity]));
  if (requested.size !== items.length) throw new ApiError(400, 'Укажите каждый товар один раз');
  const { rows } = await db.query<Line>(
    'SELECT * FROM order_items WHERE order_id=$1 ORDER BY product_id', [order.id]);
  const discount = Number(order.discount_kopecks);
  const subtotal = Number(order.total_kopecks) + discount;
  let offset = 0;
  const lines = [];
  for (const line of rows) {
    const quantity = requested.get(line.product_id);
    if (quantity) {
      if (quantity > line.quantity - line.returned_quantity) {
        throw new ApiError(409, 'Количество превышает доступное для возврата');
      }
      const gross = line.price_kopecks * quantity;
      const start = offset + line.price_kopecks * line.returned_quantity;
      const amountKopecks = gross - share(discount, start, gross, subtotal);
      lines.push({ productId: line.product_id, quantity, amountKopecks });
    }
    offset += line.price_kopecks * line.quantity;
  }
  if (lines.length !== items.length) throw new ApiError(400, 'Товар не входит в заказ');
  const amount = lines.reduce((sum, line) => sum + line.amountKopecks, 0);
  const { rows: [record] } = await db.query(
    `INSERT INTO item_returns(order_id,user_id,items,reason,amount_kopecks)
     VALUES ($1,$2,$3,$4,$5) RETURNING id`, [order.id, userId, JSON.stringify(lines), reason, amount]);
  await refundPayments(db, order, reason, { id: record.id, amount });
  for (const line of lines) {
    await db.query(`UPDATE order_items SET returned_quantity=returned_quantity+$3
                    WHERE order_id=$1 AND product_id=$2`, [order.id, line.productId, line.quantity]);
    await db.query('UPDATE products SET stock=stock+$2 WHERE id=$1', [line.productId, line.quantity]);
  }
}
