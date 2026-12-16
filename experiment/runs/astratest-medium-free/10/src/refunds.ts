import { randomUUID } from "node:crypto";
import { PoolClient } from "pg";
import { HttpError } from "./auth";
import { refundPayment } from "./payments";

// Callers hold the order lock until both the stock and the refunds are committed.
export async function refundBalance(db: PoolClient, orderId: number, requested: bigint | null,
                                    reason: string | null, returnId: string | null) {
  const { rows: payments } = await db.query(`
    SELECT p.*,p.amount_kopecks-coalesce(sum(r.amount_kopecks),0) AS available
    FROM payments p LEFT JOIN refunds r ON r.payment_id=p.id
    WHERE p.order_id=$1 GROUP BY p.id ORDER BY p.id`, [orderId]);
  const available = payments.reduce((sum,p) => sum + BigInt(p.available),0n);
  let remaining = requested ?? available;
  if (remaining > available) throw new HttpError(409, "Refund exceeds available payments");
  const receipts = [];
  for (const payment of payments) {
    if (remaining === 0n) break;
    const balance = BigInt(payment.available);
    if (balance === 0n) continue;
    const amount = remaining < balance ? remaining : balance;
    const reference = refundPayment(payment.payment_method, payment.id, amount, payment.currency);
    const { rows } = await db.query(`
      INSERT INTO refunds(order_id,provider,amount_kopecks,provider_ref,currency,reason,payment_id,return_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [orderId,payment.payment_method,amount.toString(),reference,payment.currency,reason,payment.id,returnId]);
    receipts.push(rows[0]);
    remaining -= amount;
  }
  return receipts;
}

export async function returnItems(db: PoolClient, orderId: number, requested: Map<number,number>,
                                  total: bigint, subtotal: bigint, reason: string | null) {
  const { rows: items } = await db.query(`
    SELECT i.*,coalesce(sum(r.quantity),0) AS returned FROM order_items i
    LEFT JOIN item_returns r USING (order_id,product_id) WHERE i.order_id=$1
    GROUP BY i.order_id,i.product_id ORDER BY i.product_id`, [orderId]);
  let previousGross = 0n, gross = 0n;
  const selected = items.filter(item => requested.has(item.product_id));
  if (selected.length !== requested.size) throw new HttpError(400,"Product is not in this order");
  for (const item of items) {
    const quantity = requested.get(item.product_id) ?? 0;
    if (quantity > item.quantity - Number(item.returned)) throw new HttpError(409,"Return exceeds ordered quantity");
    previousGross += BigInt(item.price_kopecks) * BigInt(item.returned);
    gross += BigInt(item.price_kopecks) * BigInt(quantity);
  }
  // Allocate the saved discount cumulatively so a sequence of returns recovers the exact order total.
  const discount = subtotal - total;
  const net = (value: bigint) => subtotal === 0n ? 0n : value - value * discount / subtotal;
  const amount = net(previousGross + gross) - net(previousGross);
  const returnId = randomUUID();
  const refunds = await refundBalance(db,orderId,amount,reason,returnId);
  for (const item of selected) {
    const quantity = requested.get(item.product_id)!;
    await db.query("INSERT INTO item_returns(return_id,order_id,product_id,quantity) VALUES ($1,$2,$3,$4)",
      [returnId,orderId,item.product_id,quantity]);
    await db.query("UPDATE products SET stock=stock+$2 WHERE id=$1",[item.product_id,quantity]);
  }
  return {return_id:returnId,order_id:orderId,amount_kopecks:amount.toString(),refunds};
}
