import type { PoolClient } from 'pg'
import type { OrderRepository } from '../application'
import type { CartItem, Order, OrderItem, OrderPrice, Status } from '../domain'
const fields = `id,user_id AS "userId",status,assembly_started AS "assemblyStarted",items,currency,
  total_kopecks::float8 AS "totalKopecks",paid_kopecks::float8 AS "paidKopecks",discount_kopecks::float8 AS "discountKopecks",promo_code AS "promoCode"`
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
  async create(user: string, items: OrderItem[], price: OrderPrice) {
    const result = await this.db.query<Order>(`INSERT INTO orders(user_id,items,total_kopecks,currency,discount_kopecks,promo_code)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING `+fields,
      [user,JSON.stringify(items),price.totalKopecks,price.currency,price.discountKopecks,price.promoCode])
    return result.rows[0]
  }
  async lockOrder(id: string, user?: string) {
    return (await this.db.query<Order>('SELECT '+fields+' FROM orders WHERE id=$1 AND ($2::uuid IS NULL OR user_id=$2) FOR UPDATE',[id,user])).rows[0]
  }
  async setBalance(id: string, status: Status, paidKopecks: number) {
    await this.db.query('UPDATE orders SET status=$2,paid_kopecks=$3 WHERE id=$1',[id,status,paidKopecks])
  }
  async startAssembly(id: string) {
    await this.db.query('UPDATE orders SET assembly_started=true WHERE id=$1',[id])
  }
  async list(user?: string) {
    const filter = user ? ' WHERE user_id=$1' : ''
    return (await this.db.query<Order>('SELECT '+fields+' FROM orders'+filter+' ORDER BY created_at DESC,id',user ? [user] : [])).rows
  }
}
