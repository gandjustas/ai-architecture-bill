import type { Pool, PoolClient } from 'pg'
import type { Product, CatalogRepository, Inventory } from '../application'
const fields = 'id,name,price_kopecks AS "priceKopecks",currency,stock'
export class PgCatalog implements CatalogRepository, Inventory {
  constructor(private db: Pool | PoolClient) {}
  async list() {
    return (await this.db.query<Product>('SELECT '+fields+' FROM products ORDER BY name,id')).rows
  }
  async create(p: Omit<Product,'id'>) {
    return (await this.db.query<Product>('INSERT INTO products(name,price_kopecks,stock,currency) VALUES ($1,$2,$3,$4) RETURNING '+fields,[p.name,p.priceKopecks,p.stock,p.currency])).rows[0]
  }
  async exists(id: string) {
    return (await this.db.query('SELECT 1 FROM products WHERE id=$1',[id])).rowCount === 1
  }
  async reserve(id: string, quantity: number) {
    return (await this.db.query<Product>('UPDATE products SET stock=stock-$2 WHERE id=$1 AND stock >= $2 RETURNING '+fields,[id,quantity])).rows[0]
  }
  async release(id: string, quantity: number) {
    await this.db.query('UPDATE products SET stock=stock+$2 WHERE id=$1',[id,quantity])
  }
}
