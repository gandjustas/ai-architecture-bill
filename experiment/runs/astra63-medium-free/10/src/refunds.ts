import type { PoolClient } from 'pg';
import { z } from 'zod';
import { HttpError, uuid } from './http.js';
import type { Currency } from './money.js';
import { refundPayment } from './payments.js';

export const reason = z.string().trim().min(1).max(500);
export const refundRequest = z.object({
  reason: reason.default('Возврат позиций заказа'),
  items: z.array(z.object({
    product_id: uuid.toLowerCase(),
    quantity: z.number().int().min(1).max(10000)
  }).strict()).min(1)
}).strict().refine(data => new Set(data.items.map(i => i.product_id)).size === data.items.length,
  'Товар указан несколько раз');

type Order = {
  currency: Currency;
  subtotal_kopecks: string;
  total_kopecks: string;
};

type Row = {
  product_id: string;
  quantity: number;
  returned_quantity: number;
  price_kopecks: number;
};

// Каждой единице соответствует постоянный отрезок исходной суммы в порядке UUID.
// Разность округлённых границ исключает потерю копеек при дроблении возвратов.
export function itemAmount(start: number, length: number, subtotal: bigint, total: bigint) {
  const boundary = (n: number) => (BigInt(n) * total + subtotal / 2n) / subtotal;
  return Number(boundary(start + length) - boundary(start));
}

// Вызывается только после блокировки заказа. Без списка позиций выполняется отмена.
export async function returnItems(
  client: PoolClient, id: string, order: Order, message: string,
  requested?: z.infer<typeof refundRequest>['items']
) {
  const { rows } = await client.query<Row>(
    `SELECT product_id, quantity, returned_quantity, price_kopecks
     FROM order_items WHERE order_id = $1 ORDER BY product_id`, [id]
  );
  const quantities = new Map(requested?.map(i => [i.product_id, i.quantity] as const));
  const items: { product_id: string; quantity: number; amount_kopecks: number }[] = [];
  let offset = 0;
  for (const row of rows) {
    const available = row.quantity - row.returned_quantity;
    const quantity = requested ? (quantities.get(row.product_id) ?? 0) : available;
    if (quantity > available) throw new HttpError(409, 'Превышено количество для возврата');
    if (quantity) {
      const amount = itemAmount(offset + row.returned_quantity * row.price_kopecks,
        quantity * row.price_kopecks, BigInt(order.subtotal_kopecks), BigInt(order.total_kopecks));
      items.push({ product_id: row.product_id, quantity, amount_kopecks: amount });
      quantities.delete(row.product_id);
    }
    offset += row.quantity * row.price_kopecks;
  }
  if (quantities.size) throw new HttpError(400, 'Товар отсутствует в заказе');

  const { rows: payments } = await client.query<{
    payment_id: string; payment_method: 'card' | 'paypal'; available: string;
  }>(
    `SELECT payment_id, payment_method, amount_kopecks - refunded_kopecks AS available
     FROM payment_balances WHERE order_id = $1
     ORDER BY paid_at NULLS FIRST, payment_id`, [id]
  );
  const available = payments.reduce((sum, p) => sum + Number(p.available), 0);
  const amount = requested ? items.reduce((sum, i) => sum + i.amount_kopecks, 0) : available;
  if (requested && !payments.length) {
    throw new HttpError(409, 'Нет платежей для возврата');
  }
  if (amount > available) throw new HttpError(409, 'Сумма возврата превышает остаток оплаты');

  // Порядок блокировки товаров совпадает с оформлением заказа.
  for (const item of items) {
    await client.query(
      'UPDATE products SET stock = stock + $2 WHERE id = $1', [item.product_id, item.quantity]
    );
    await client.query(
      `UPDATE order_items SET returned_quantity = returned_quantity + $3
       WHERE order_id = $1 AND product_id = $2`, [id, item.product_id, item.quantity]
    );
  }
  if (!requested && amount === 0) return null;
  const { rows: [operation] } = await client.query(
    `INSERT INTO order_refunds(order_id, kind, reason, amount_kopecks, items)
     VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [id, requested ? 'items' : 'cancellation', message, amount, JSON.stringify(items)]
  );
  let remaining = amount;
  for (const payment of payments) {
    if (!remaining) break;
    const amountMinor = Math.min(remaining, Number(payment.available));
    if (amountMinor === 0) continue;
    const refundId = refundPayment(payment.payment_method, payment.payment_id,
      { currency: order.currency, amountMinor }, message);
    await client.query(
      `INSERT INTO payment_refunds(refund_id, operation_id, payment_id, amount_kopecks)
       VALUES ($1,$2,$3,$4)`, [refundId, operation.id, payment.payment_id, amountMinor]
    );
    remaining -= amountMinor;
  }
  return operation.id as string;
}
