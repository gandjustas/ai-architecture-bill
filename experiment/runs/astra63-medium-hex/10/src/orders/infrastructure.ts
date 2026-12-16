import type { PoolClient } from 'pg';
import type { BuyerNotifications, CartRepository, OrderRepository, OrderScope } from './ports';
import type { Draft, Item, Order } from './domain';
import type { ItemReturn } from './returns';

export class PgCarts implements CartRepository {
  constructor(private db: PoolClient) {}
  async lock(owner: string) {
    await this.db.query('INSERT INTO carts(buyer_id) VALUES ($1) ON CONFLICT DO NOTHING', [owner]);
    await this.db.query('SELECT buyer_id FROM carts WHERE buyer_id=$1 FOR UPDATE', [owner]);
  }
  async items(owner: string) {
    return (await this.db.query<Item>(
      'SELECT product_id AS "productId",quantity FROM cart_items WHERE buyer_id=$1 ORDER BY product_id',
      [owner])).rows;
  }
  async set(owner: string, item: Item) {
    if (item.quantity === 0) {
      await this.db.query('DELETE FROM cart_items WHERE buyer_id=$1 AND product_id=$2', [owner,item.productId]);
      return;
    }
    await this.db.query(`
      INSERT INTO cart_items(buyer_id,product_id,quantity) VALUES ($1,$2,$3)
      ON CONFLICT (buyer_id,product_id) DO UPDATE SET quantity=excluded.quantity`,
      [owner,item.productId,item.quantity]);
  }
  async clear(owner: string) {
    await this.db.query('DELETE FROM cart_items WHERE buyer_id=$1', [owner]);
  }
}

// The database constrains total to the safe integer range. pg returns bigint as text.
type Row = Omit<Order, 'total' | 'subtotal' | 'discount' | 'paidAmount' | 'refundedAmount'> & {
  total: string; subtotal: string; discount: string; paidAmount: string; refundedAmount: string;
};
const selectOrder = `
  SELECT o.id,o.buyer_id AS "buyerId",o.total,o.currency,o.status,o.created_at AS "createdAt",
    o.subtotal,o.discount,o.promo_code AS "promoCode",o.paid_amount AS "paidAmount",
    o.refunded_amount AS "refundedAmount",
    o.assembly_started AS "assemblyStarted",o.cancellation_reason AS "cancellationReason",
    o.delivery_region AS "deliveryRegion",o.delivery_address AS "deliveryAddress",
    (SELECT json_agg(json_build_object('productId',i.product_id,'quantity',i.quantity,
          'returnedQuantity',i.returned_quantity,
          'price',i.price,'currency',o.currency,'name',i.name) ORDER BY i.product_id)
     FROM order_items i WHERE i.order_id=o.id) AS items
  FROM orders o`;

function decode(row: Row): Order {
  return { ...row, total: Number(row.total), subtotal: Number(row.subtotal), discount: Number(row.discount),
    paidAmount: Number(row.paidAmount), refundedAmount: Number(row.refundedAmount) };
}

export class PgOrders implements OrderRepository {
  constructor(private db: PoolClient) {}
  async insert(draft: Draft) {
    const { rows } = await this.db.query<Pick<Order,'id' | 'createdAt'>>(`
      INSERT INTO orders(buyer_id,total,currency,status,subtotal,discount,promo_code,delivery_address)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,created_at AS "createdAt"`,
      [draft.buyerId,draft.total,draft.currency,draft.status,draft.subtotal,draft.discount,draft.promoCode,
       draft.deliveryAddress]);
    for (const item of draft.items) {
      await this.db.query(`
        INSERT INTO order_items(order_id,product_id,name,price,quantity) VALUES ($1,$2,$3,$4,$5)`,
        [rows[0].id,item.productId,item.name,item.price,item.quantity]);
    }
    return { ...draft, ...rows[0] };
  }
  async list(scope: OrderScope) {
    const filter = 'buyerId' in scope ? ' WHERE o.buyer_id=$1' : ' WHERE o.delivery_region=$1';
    const result = await this.db.query<Row>(selectOrder + filter + ' ORDER BY o.created_at DESC,o.id',
      ['buyerId' in scope ? scope.buyerId : scope.deliveryRegion]);
    return result.rows.map(decode);
  }
  async lock(id: string, scope: OrderScope) {
    const filter = 'buyerId' in scope ? ' AND o.buyer_id=$2' : ' AND o.delivery_region=$2';
    const locked = await this.db.query(
      'SELECT o.id FROM orders o WHERE o.id=$1' + filter + ' FOR UPDATE',
      [id, 'buyerId' in scope ? scope.buyerId : scope.deliveryRegion]);
    if (!locked.rowCount) return undefined;
    // READ COMMITTED needs a fresh statement snapshot for items after waiting on a concurrent return.
    const result = await this.db.query<Row>(selectOrder + ' WHERE o.id=$1', [id]);
    return decode(result.rows[0]);
  }
  async update(order: Order) {
    await this.db.query(
      'UPDATE orders SET status=$2,assembly_started=$3,cancellation_reason=$4,paid_amount=$5,refunded_amount=$6 WHERE id=$1',
      [order.id, order.status, order.assemblyStarted, order.cancellationReason, order.paidAmount, order.refundedAmount]);
  }
  async recordReturn(orderId: string, actorId: string, detail: ItemReturn) {
    for (const item of detail.items) {
      await this.db.query(
        'UPDATE order_items SET returned_quantity=returned_quantity+$3 WHERE order_id=$1 AND product_id=$2',
        [orderId, item.productId, item.quantity]);
    }
    await this.db.query(
      'INSERT INTO order_returns(order_id,actor_id,items,amount,reason) VALUES ($1,$2,$3,$4,$5)',
      [orderId, actorId, JSON.stringify(detail.items), detail.amount, detail.reason]);
  }
}

export const notificationStub: BuyerNotifications = {
  async cancelled(buyerId, orderId, refundedAmount, currency, reason) {
    const digits = String(refundedAmount).padStart(3, '0');
    const refund = refundedAmount
      ? ' Возвращено ' + digits.slice(0, -2) + ',' + digits.slice(-2) + ' ' + currency + '.'
      : '';
    console.info({ recipient: buyerId, message: 'Заказ ' + orderId + ' отменён.' + refund + ' Причина — ' + reason });
  }
};
