import type { PoolClient } from 'pg'
import type { OrderRepository, OrderScope } from '../application'
import type { CartItem, DeliveryAddress, Order, OrderItem, OrderPrice, Status } from '../domain'
const fields = `id,user_id AS "userId",status,assembly_started AS "assemblyStarted",items,currency,delivery_address AS "deliveryAddress",delivery_region AS "deliveryRegion",
  total_kopecks::float8 AS "totalKopecks",paid_kopecks::float8 AS "paidKopecks",returned_kopecks::float8 AS "returnedKopecks",discount_kopecks::float8 AS "discountKopecks",promo_code AS "promoCode"`
function scopeFilter(scope: OrderScope) {
  return 'region' in scope
    ? {clause: 'delivery_region=$1', value: scope.region}
    : {clause: 'user_id=$1', value: scope.userId}
}

export class PgOrders implements OrderRepository {
  constructor(private db: PoolClient) {}
  async lockCart(id: string) {
    await this.db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',[id])
  }
  async cart(id: string) {
    return (await this.db.query<CartItem>('SELECT product_id AS "productId",quantity FROM cart_items WHERE user_id=$1 ORDER BY product_id',[id])).rows
  }
  async setQuantity(user: string, product: string, quantity: number) {
    if (!quantity) {
      await this.db.query('DELETE FROM cart_items WHERE user_id=$1 AND product_id=$2',[user,product])
      return
    }
    await this.db.query(`INSERT INTO cart_items(user_id,product_id,quantity) VALUES ($1,$2,$3)
      ON CONFLICT(user_id,product_id) DO UPDATE SET quantity=excluded.quantity`,[user,product,quantity])
  }
  async clear(id: string) { await this.db.query('DELETE FROM cart_items WHERE user_id=$1',[id]) }
  async create(user: string, items: OrderItem[], price: OrderPrice, address: DeliveryAddress) {
    const result = await this.db.query<Order>(`INSERT INTO orders(user_id,items,total_kopecks,currency,discount_kopecks,promo_code,delivery_address)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING `+fields,
      [user,JSON.stringify(items),price.totalKopecks,price.currency,price.discountKopecks,price.promoCode,JSON.stringify(address)])
    return result.rows[0]
  }
  async lockOrder(id: string, scope: OrderScope) {
    const filter = scopeFilter(scope)
    return (await this.db.query<Order>('SELECT '+fields+' FROM orders WHERE id=$2 AND '+filter.clause+' FOR UPDATE',[filter.value,id])).rows[0]
  }
  async setBalance(id: string, status: Status, paidKopecks: number) {
    await this.db.query('UPDATE orders SET status=$2,paid_kopecks=$3 WHERE id=$1',[id,status,paidKopecks])
  }
  async startAssembly(id: string) {
    await this.db.query('UPDATE orders SET assembly_started=true WHERE id=$1',[id])
  }
  async saveReturn(orderId: string, items: OrderItem[], returned: CartItem[], amount: number, reason: string) {
    const result = await this.db.query<{id:string}>(`INSERT INTO item_returns(order_id,items,amount_kopecks,reason)
      VALUES ($1,$2,$3,$4) RETURNING id`,[orderId,JSON.stringify(returned),amount,reason])
    await this.db.query(`UPDATE orders SET items=$2,paid_kopecks=paid_kopecks-$3,
      returned_kopecks=returned_kopecks+$3 WHERE id=$1`,[orderId,JSON.stringify(items),amount])
    return result.rows[0].id
  }
  async list(scope: OrderScope) {
    const filter = scopeFilter(scope)
    return (await this.db.query<Order>('SELECT '+fields+' FROM orders WHERE '+filter.clause+' ORDER BY created_at DESC,id',[filter.value])).rows
  }
}
