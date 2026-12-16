import { PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { Currency } from '../../shared/money';
import { OrderFilter, OrderRepository } from '../application';
import { DeliveryAddress, Order, OrderDiscount, OrderLine, Item, Status } from '../domain';

const header = 'id,buyer_id AS "buyerId",created_at AS "createdAt",currency,status,assembly_started AS "assemblyStarted",' +
  'promo_code AS "promoCode",discount_percent AS "discountPercent",delivery_address AS "deliveryAddress",delivery_region AS "deliveryRegion"';
function scopeColumn(filter: OrderFilter) {
  return 'buyerId' in filter ? { column: 'buyer_id', value: filter.buyerId } : { column: 'delivery_region', value: filter.region };
}
const itemFields = 'product_id AS "productId",quantity';
export class PgOrders implements OrderRepository {
  constructor(private db: PoolClient) {}
  async lockCart(buyer: string) {
    await this.db.query('INSERT INTO carts VALUES ($1) ON CONFLICT DO NOTHING', [buyer]);
    await this.db.query('SELECT buyer_id FROM carts WHERE buyer_id=$1 FOR UPDATE', [buyer]);
  }
  async cart(buyer: string) {
    return (await this.db.query<Item>(
      'SELECT ' + itemFields + ' FROM cart_items WHERE buyer_id=$1 ORDER BY product_id', [buyer])).rows;
  }
  async setItem(buyer: string, item: Item) {
    await this.db.query(
      'INSERT INTO cart_items(buyer_id,product_id,quantity) VALUES ($1,$2,$3) ' +
      'ON CONFLICT(buyer_id,product_id) DO UPDATE SET quantity=excluded.quantity',
      [buyer,item.productId,item.quantity]);
  }
  async removeItem(buyer: string, id: string) {
    await this.db.query('DELETE FROM cart_items WHERE buyer_id=$1 AND product_id=$2', [buyer,id]);
  }
  async clear(buyer: string) {
    await this.db.query('DELETE FROM cart_items WHERE buyer_id=$1', [buyer]);
  }
  async create(buyer: string, lines: OrderLine[], currency: Currency, discount: OrderDiscount, address: DeliveryAddress) {
    const id = randomUUID();
    const res = await this.db.query<Omit<Order,'items'>>(
      "INSERT INTO orders(id,buyer_id,currency,status,promo_code,discount_percent,delivery_address) VALUES ($1,$2,$3,'pending',$4,$5,$6) RETURNING " + header,
      [id, buyer, currency, discount.promoCode, discount.discountPercent, address]);
    for (const line of lines) {
      await this.db.query('INSERT INTO order_items(order_id,product_id,name,price_kopecks,quantity) VALUES ($1,$2,$3,$4,$5)',
        [id,line.productId,line.name,line.priceKopecks,line.quantity]);
    }
    return { ...res.rows[0], items: lines };
  }
  async locked(id: string, filter: OrderFilter) {
    const { column, value } = scopeColumn(filter);
    const result = await this.db.query<Omit<Order,'items'>>('SELECT ' + header + ' FROM orders WHERE id=$1 AND ' + column + '=$2 FOR UPDATE', [id, value]);
    if (!result.rows.length) return null;
    const items = await this.db.query<Omit<OrderLine,'currency'>>(
      'SELECT ' + itemFields + ',name,price_kopecks AS "priceKopecks" FROM order_items WHERE order_id=$1 ORDER BY product_id', [id]);
    return { ...result.rows[0], items: items.rows.map(item => ({ ...item, currency: result.rows[0].currency })) };
  }
  async markAssemblyStarted(id: string) {
    await this.db.query('UPDATE orders SET assembly_started=true WHERE id=$1', [id]);
  }
  async setStatus(id: string, status: Status) {
    await this.db.query('UPDATE orders SET status=$2 WHERE id=$1', [id,status]);
  }
  async list(filter: OrderFilter) {
    const { column, value } = scopeColumn(filter);
    const result = await this.db.query<Order>(`
      SELECT o.id,o.buyer_id AS "buyerId",o.created_at AS "createdAt",o.currency,o.status,
        o.assembly_started AS "assemblyStarted",
        o.promo_code AS "promoCode",o.discount_percent AS "discountPercent",
        o.delivery_address AS "deliveryAddress",o.delivery_region AS "deliveryRegion",
        json_agg(json_build_object('productId',i.product_id,'quantity',i.quantity,'name',i.name,
          'currency',o.currency,'priceKopecks',i.price_kopecks) ORDER BY i.product_id) AS items
      FROM orders o JOIN order_items i ON i.order_id=o.id
      WHERE o.${column}=$1
      GROUP BY o.id ORDER BY o.created_at DESC,o.id`, [value]);
    return result.rows;
  }
}
