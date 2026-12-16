import { randomUUID } from "node:crypto";
import { PoolClient } from "pg";
import { HttpError, intField, invalid, objectBody, uuid } from "./http";
import { Currency } from "./money";
import { PaymentMethod, refundPayment } from "./payments";

type OrderIdentity = { id: string; currency: Currency };

interface ReturnableOrder extends OrderIdentity {
  status: "pending" | "paid" | "delivered" | "cancelled";
  subtotal_minor: string;
  discount_minor: string;
}

interface ItemQuantity {
  product_id: string;
  quantity: number;
}

export interface ItemReturnRequest {
  quantities: Map<string, number>;
  reason: string | null;
  idempotencyKey: string | null;
}

export function readItemReturn(value: unknown, idempotencyKey: string | null): ItemReturnRequest {
  const { items, reason } = objectBody(value);
  if (!Array.isArray(items) || items.length === 0) invalid("Provide at least one item to return");
  if (reason != null && (typeof reason !== "string" || !reason.trim() || reason.includes("\0"))) {
    invalid("reason must be a non-empty string when provided");
  }
  const quantities = new Map<string, number>();
  for (const value of items) {
    const item = objectBody(value);
    if (typeof item.product_id !== "string") invalid("product_id is required");
    const productId = uuid(item.product_id).toLowerCase();
    if (quantities.has(productId)) invalid("List each product_id once");
    quantities.set(productId, intField(item.quantity, "quantity", 1));
  }
  return { quantities, reason: typeof reason === "string" ? reason.trim() : null, idempotencyKey };
}

async function loadOrderItems(client: PoolClient, orderId: string) {
  const { rows } = await client.query<ItemQuantity & { unit_price_minor: number; returned_quantity: number }>(
    `SELECT i.product_id, i.quantity, i.unit_price_minor,
            COALESCE((SELECT sum(ri.quantity) FROM order_return_items ri
                       WHERE ri.order_id = i.order_id AND ri.product_id = i.product_id), 0)::integer AS returned_quantity
       FROM order_items i WHERE i.order_id = $1 ORDER BY i.product_id`,
    [orderId],
  );
  return rows;
}

async function releaseInventory(
  client: PoolClient,
  items: ItemQuantity[],
  { releaseReservation, restock }: { releaseReservation: boolean; restock: boolean },
): Promise<void> {
  if (items.length === 0) return;
  const productIds = items.map((item) => item.product_id);
  // Use the same UUID lock order as checkout.
  await client.query("SELECT id FROM products WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE", [productIds]);
  await client.query(
    `UPDATE products p
        SET reserved = p.reserved - CASE WHEN $3 THEN i.quantity ELSE 0 END,
            stock = p.stock + CASE WHEN $4 THEN i.quantity ELSE 0 END
       FROM unnest($1::uuid[], $2::integer[]) AS i(product_id, quantity)
      WHERE p.id = i.product_id`,
    [productIds, items.map((item) => item.quantity), releaseReservation, restock],
  );
}

export async function settleOrderInventory(client: PoolClient, orderId: string, restock: boolean): Promise<void> {
  const items = (await loadOrderItems(client, orderId))
    .map(({ product_id, quantity, returned_quantity }) => ({ product_id, quantity: quantity - returned_quantity }))
    .filter((item) => item.quantity > 0);
  await releaseInventory(client, items, { releaseReservation: true, restock });
}

export async function refundOrderPayments(
  client: PoolClient,
  order: OrderIdentity,
  { amountMinor, reason, returnId }: { amountMinor: bigint | null; reason: string | null; returnId: string | null },
): Promise<boolean> {
  if (amountMinor === 0n) return false;
  const { rows } = await client.query<{
    id: string;
    method: PaymentMethod;
    provider_payment_id: string;
    available_minor: string;
  }>(
    `SELECT p.id, p.method, p.provider_payment_id,
            (p.amount_minor - COALESCE(
              (SELECT sum(r.amount_minor) FROM refunds r WHERE r.payment_id = p.id), 0
            ))::text AS available_minor
       FROM payments p WHERE p.order_id = $1 ORDER BY p.paid_at, p.id`,
    [order.id],
  );
  const available = rows.reduce((total, payment) => total + BigInt(payment.available_minor), 0n);
  if (amountMinor !== null && amountMinor > available) {
    throw new HttpError(409, "refund_exceeds_paid", "Refund exceeds the amount paid and not yet refunded");
  }
  const amount = amountMinor ?? available;
  let remaining = amount;
  for (const payment of rows) {
    if (remaining === 0n) break;
    const balance = BigInt(payment.available_minor);
    if (balance === 0n) continue;
    const allocated = remaining < balance ? remaining : balance;
    const refundId = randomUUID();
    const money = { currency: order.currency, amountMinor: allocated.toString() };
    const receipt = refundPayment(payment.method, payment.provider_payment_id, refundId, money, reason);
    await client.query(
      `INSERT INTO refunds (id, payment_id, return_id, provider_refund_id, amount_minor, reason)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [refundId, payment.id, returnId, receipt.id, money.amountMinor, receipt.reason],
    );
    remaining -= allocated;
  }
  return amount > 0n;
}

async function isReturnReplay(client: PoolClient, orderId: string, request: ItemReturnRequest): Promise<boolean> {
  if (request.idempotencyKey === null) return false;
  const { rows } = await client.query<ItemQuantity & { reason: string | null }>(
    `SELECT i.product_id, i.quantity, r.reason
       FROM order_returns r JOIN order_return_items i ON i.return_id = r.id
      WHERE r.order_id = $1 AND r.idempotency_key = $2`,
    [orderId, request.idempotencyKey],
  );
  if (!rows.length) return false;
  if (rows[0].reason !== request.reason || rows.length !== request.quantities.size ||
      rows.some((item) => request.quantities.get(item.product_id) !== item.quantity)) {
    throw new HttpError(409, "return_key_conflict", "This Idempotency-Key was used for a different return");
  }
  return true;
}

export async function returnOrderItems(client: PoolClient, order: ReturnableOrder, request: ItemReturnRequest): Promise<void> {
  if (await isReturnReplay(client, order.id, request)) return;
  if (order.status === "cancelled") {
    throw new HttpError(409, "invalid_order_status", "Cannot return items from a cancelled order");
  }

  const subtotal = BigInt(order.subtotal_minor);
  const discount = BigInt(order.discount_minor);
  const items: Array<ItemQuantity & { amountMinor: bigint }> = [];
  let grossThroughLine = 0n;
  let amountMinor = 0n;
  for (const item of await loadOrderItems(client, order.id)) {
    const unitPrice = BigInt(item.unit_price_minor);
    const grossBeforeLine = grossThroughLine;
    grossThroughLine += unitPrice * BigInt(item.quantity);
    const quantity = request.quantities.get(item.product_id);
    if (quantity === undefined) continue;
    if (quantity > item.quantity - item.returned_quantity) {
      throw new HttpError(409, "return_quantity_exceeds_order", `Too many units to return for product ${item.product_id}`);
    }

    // Allocate the checkout discount across the original units in product UUID order.
    // Differences of cumulative shares keep rounding consistent across repeated returns.
    const start = grossBeforeLine + unitPrice * BigInt(item.returned_quantity);
    const gross = unitPrice * BigInt(quantity);
    const end = start + gross;
    const discountShare = subtotal === 0n ? 0n : discount * end / subtotal - discount * start / subtotal;
    const lineAmount = gross - discountShare;
    items.push({ product_id: item.product_id, quantity, amountMinor: lineAmount });
    amountMinor += lineAmount;
  }
  if (items.length !== request.quantities.size) {
    throw new HttpError(400, "return_item_not_in_order", "Every returned product must be in the order");
  }

  const { rows } = await client.query<{ id: string }>(
    "INSERT INTO order_returns (order_id, amount_minor, reason, idempotency_key) VALUES ($1, $2, $3, $4) RETURNING id",
    [order.id, amountMinor.toString(), request.reason, request.idempotencyKey],
  );
  const returnId = rows[0].id;
  await client.query(
    `INSERT INTO order_return_items (return_id, order_id, product_id, quantity, amount_minor)
     SELECT $1, $2, product_id, quantity, amount_minor
       FROM unnest($3::uuid[], $4::integer[], $5::bigint[]) AS i(product_id, quantity, amount_minor)`,
    [
      returnId, order.id, items.map((item) => item.product_id), items.map((item) => item.quantity),
      items.map((item) => item.amountMinor.toString()),
    ],
  );
  await refundOrderPayments(client, order, { amountMinor, reason: request.reason, returnId });
  await releaseInventory(client, items, { releaseReservation: order.status !== "delivered", restock: true });
}
