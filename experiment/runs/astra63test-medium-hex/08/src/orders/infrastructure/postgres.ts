import type { PoolClient } from "pg";
import type { OrdersRepository, PaymentSummary } from "../ports.js";
import type { Order, CartItem } from "../domain.js";
const fields = `
  id, buyer_id AS "buyerId", items, status, currency,
  payments,
  to_json(total_kopecks) AS "totalKopecks",
  to_json(total_kopecks + discount_kopecks) AS "subtotalKopecks",
  to_json(discount_kopecks) AS "discountKopecks", promo_code AS "promoCode",
  assembly_started AS "assemblyStarted", cancellation_reason AS "cancellationReason"`;
export class PgOrders implements OrdersRepository {
  constructor(private db: PoolClient) {}
  async lockCart(id: number) {
    await this.db.query("SELECT pg_advisory_xact_lock(1,$1)", [id]);
  }
  async cart(id: number) {
    return (
      await this.db.query<CartItem>(
        'SELECT product_id AS "productId", quantity FROM cart_items WHERE buyer_id=$1 ORDER BY product_id',
        [id],
      )
    ).rows;
  }
  async setItem(id: number, { productId, quantity }: CartItem) {
    if (quantity === 0)
      await this.db.query(
        "DELETE FROM cart_items WHERE buyer_id=$1 AND product_id=$2",
        [id, productId],
      );
    else
      await this.db.query(
        "INSERT INTO cart_items VALUES($1,$2,$3) ON CONFLICT(buyer_id,product_id) DO UPDATE SET quantity=excluded.quantity",
        [id, productId, quantity],
      );
  }
  async clear(id: number) {
    await this.db.query("DELETE FROM cart_items WHERE buyer_id=$1", [id]);
  }
  async insert(order: Omit<Order, "id">) {
    const { rows } = await this.db.query<{ id: number }>(
      `INSERT INTO orders(buyer_id,items,status,total_kopecks,currency,discount_kopecks,promo_code)
       VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [
        order.buyerId,
        JSON.stringify(order.items),
        order.status,
        order.totalKopecks,
        order.currency,
        order.discountKopecks,
        order.promoCode,
      ],
    );
    return { ...order, id: rows[0].id };
  }
  async lockOrder(id: number) {
    return (
      await this.db.query<Order>(
        "SELECT " + fields + " FROM orders WHERE id=$1 FOR UPDATE",
        [id],
      )
    ).rows[0];
  }
  async saveStatus(order: Order) {
    await this.db.query(
      "UPDATE orders SET status=$2, payments=$3, assembly_started=$4, cancellation_reason=$5 WHERE id=$1",
      [
        order.id,
        order.status,
        JSON.stringify(order.payments),
        order.assemblyStarted,
        order.cancellationReason,
      ],
    );
  }
  async listPayments() {
    const result = await this.db.query<PaymentSummary>(`
      SELECT id AS "orderId", p->>'id' AS "paymentId", p->>'method' AS "paymentMethod",
             p->'amountKopecks' AS "amountKopecks", currency, p->'refund' AS refund,
             CASE WHEN p->>'refund' IS NULL THEN 'paid' ELSE 'refunded' END AS status
      FROM orders CROSS JOIN LATERAL jsonb_array_elements(payments) WITH ORDINALITY AS parts(p,pos)
      ORDER BY id DESC,pos DESC`);
    return result.rows;
  }
  async list(buyer?: number) {
    return (
      await this.db.query<Order>(
        "SELECT " +
          fields +
          " FROM orders WHERE ($1::int IS NULL OR buyer_id=$1) ORDER BY id DESC",
        [buyer ?? null],
      )
    ).rows;
  }
}
