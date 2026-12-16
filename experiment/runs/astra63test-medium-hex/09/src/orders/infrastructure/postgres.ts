import type { PoolClient } from "pg";
import type { OrdersRepository, PaymentSummary, OrderScope } from "../ports.js";
import type { Order, CartItem } from "../domain.js";
const fields = `
  id, buyer_id AS "buyerId", items, status, currency,
  payments,delivery_address AS "deliveryAddress",delivery_region AS "deliveryRegion",
  to_json(total_kopecks) AS "totalKopecks",
  to_json(total_kopecks + discount_kopecks) AS "subtotalKopecks",
  to_json(discount_kopecks) AS "discountKopecks", promo_code AS "promoCode",
  assembly_started AS "assemblyStarted", cancellation_reason AS "cancellationReason"`;
function filter(scope: OrderScope) {
  return "buyerId" in scope
    ? { sql: "buyer_id=$1", value: scope.buyerId }
    : { sql: "delivery_region=$1", value: scope.region };
}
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
      `INSERT INTO orders(buyer_id,items,status,total_kopecks,currency,discount_kopecks,promo_code,delivery_address)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [
        order.buyerId,
        JSON.stringify(order.items),
        order.status,
        order.totalKopecks,
        order.currency,
        order.discountKopecks,
        order.promoCode,
        order.deliveryAddress,
      ],
    );
    return { ...order, id: rows[0].id };
  }
  async lockOrder(id: number, scope: OrderScope) {
    const { sql, value } = filter(scope);
    return (
      await this.db.query<Order>(
        "SELECT " +
          fields +
          " FROM orders WHERE " +
          sql +
          " AND id=$2 FOR UPDATE",
        [value, id],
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
  async listPayments(region: string) {
    const result = await this.db.query<PaymentSummary>(
      `
      SELECT id AS "orderId", p->>'id' AS "paymentId", p->>'method' AS "paymentMethod",
             p->'amountKopecks' AS "amountKopecks", currency, p->'refund' AS refund,
             CASE WHEN p->>'refund' IS NULL THEN 'paid' ELSE 'refunded' END AS status
      FROM orders CROSS JOIN LATERAL jsonb_array_elements(payments) WITH ORDINALITY AS parts(p,pos)
      WHERE delivery_region=$1
      ORDER BY id DESC,pos DESC`,
      [region],
    );
    return result.rows;
  }
  async list(scope: OrderScope) {
    const { sql, value } = filter(scope);
    return (
      await this.db.query<Order>(
        "SELECT " + fields + " FROM orders WHERE " + sql + " ORDER BY id DESC",
        [value],
      )
    ).rows;
  }
}
