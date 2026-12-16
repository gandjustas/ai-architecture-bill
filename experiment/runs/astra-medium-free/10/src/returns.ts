import { PoolClient } from 'pg';
import { HttpError, positiveInt } from './errors';
import { Currency, refundPayment } from './payments';

type ReturnItem = { product_id: number; quantity: number };
type ReturnOrder = { currency: Currency; subtotal_kopecks: string; total_kopecks: string; status: string };

function requestedItems(input: unknown): ReturnItem[] {
  if (!Array.isArray(input) || !input.length) throw new HttpError(400, 'Укажите позиции для возврата');
  const seen = new Set<number>();
  const items = input.map(item => {
    const product_id = positiveInt(item?.product_id);
    if (seen.has(product_id)) throw new HttpError(400, 'Укажите каждую позицию один раз');
    seen.add(product_id);
    return { product_id, quantity: positiveInt(item?.quantity) };
  });
  return items.sort((a, b) => a.product_id - b.product_id);
}

// Вызывается под блокировкой заказа. При отмене возвращается весь доступный остаток.
export async function distributeRefund(client: PoolClient, orderId: number, currency: Currency,
    reason: string, requested: bigint | null, returnId: string | null) {
  const { rows } = await client.query(
    `SELECT id,payment_ref,payment_method,amount_kopecks-coalesce(refund_amount_kopecks,0) AS available
     FROM payment_details WHERE order_id=$1 ORDER BY id`, [orderId]
  );
  const available = rows.reduce<bigint>((sum, p) => sum + BigInt(p.available), 0n);
  let remaining = requested ?? available;
  if (remaining > available) throw new HttpError(409, 'Сумма возврата превышает доступную сумму платежей');
  for (const payment of rows) {
    if (remaining === 0n) break;
    const balance = BigInt(payment.available);
    if (balance === 0n) continue;
    const amount = balance < remaining ? balance : remaining;
    const refund = refundPayment(payment.payment_method, payment.payment_ref,
      { currency, minorUnits: amount.toString() }, reason);
    await client.query(
      'INSERT INTO payment_refunds(refund_ref,payment_id,return_id,amount_kopecks,reason) VALUES ($1,$2,$3,$4,$5)',
      [refund.refund_ref, payment.id, returnId, amount.toString(), reason]
    );
    remaining -= amount;
  }
  return (requested ?? available).toString();
}

export async function returnItems(client: PoolClient, orderId: number, order: ReturnOrder,
    body: { items?: unknown; reason?: unknown } | undefined, key?: string) {
  const items = requestedItems(body?.items);
  const reason = body?.reason === undefined ? 'Возврат позиций заказа' : body.reason;
  if (typeof reason !== 'string' || !reason.trim() || reason.includes('\0')) throw new HttpError(400, 'Некорректная причина возврата');
  if (key !== undefined) {
    if (!key.trim() || key.length > 200) throw new HttpError(400, 'Некорректный Idempotency-Key');
    const { rows: [prior] } = await client.query(
      `SELECT id,items,amount_kopecks,reason,items=$3::jsonb AND reason=$4 AS matches
       FROM item_returns WHERE order_id=$1 AND request_key=$2`, [orderId, key, JSON.stringify(items), reason]
    );
    if (prior) {
      if (!prior.matches) throw new HttpError(409, 'Ключ уже использован для другого возврата');
      return { id: prior.id, items: prior.items, amount_kopecks: prior.amount_kopecks, currency: order.currency };
    }
  }
  if (order.status === 'cancelled') throw new HttpError(409, 'Заказ отменён');
  const quantities = new Map(items.map(item => [item.product_id, item.quantity]));
  const { rows } = await client.query(
    'SELECT product_id,price_kopecks,quantity,returned_quantity FROM order_items WHERE order_id=$1 ORDER BY product_id', [orderId]
  );
  const subtotal = BigInt(order.subtotal_kopecks);
  const total = BigInt(order.total_kopecks);
  const netAt = (gross: bigint) => subtotal === 0n ? 0n : gross * total / subtotal;
  let amount = 0n;
  let offset = 0n;
  for (const row of rows) {
    const count = quantities.get(row.product_id);
    const price = BigInt(row.price_kopecks);
    if (count !== undefined) {
      if (count > row.quantity - row.returned_quantity) throw new HttpError(409, 'Превышено доступное количество товара');
      // Разность накопленных стоимостей сохраняет копейки при дроблении возвратов.
      const start = offset + price * BigInt(row.returned_quantity);
      amount += netAt(start + price * BigInt(count)) - netAt(start);
      quantities.delete(row.product_id);
    }
    offset += price * BigInt(row.quantity);
  }
  if (quantities.size) throw new HttpError(400, 'Товар отсутствует в заказе');
  const { rows: [receipt] } = await client.query(
    `INSERT INTO item_returns(order_id,items,reason,request_key,amount_kopecks) VALUES ($1,$2,$3,$4,$5)
     RETURNING id,items,amount_kopecks`, [orderId, JSON.stringify(items), reason, key ?? null, amount.toString()]
  );
  await distributeRefund(client, orderId, order.currency, reason, amount, receipt.id);
  for (const item of items) {
    await client.query('UPDATE products SET stock=stock+$2 WHERE id=$1', [item.product_id, item.quantity]);
    await client.query(
      'UPDATE order_items SET returned_quantity=returned_quantity+$3 WHERE order_id=$1 AND product_id=$2',
      [orderId, item.product_id, item.quantity]
    );
  }
  return { ...receipt, currency: order.currency };
}
