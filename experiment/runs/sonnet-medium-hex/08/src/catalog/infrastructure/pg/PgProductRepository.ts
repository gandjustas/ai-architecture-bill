import { Database } from '../../../shared/infrastructure/pg/Database';
import { ProductRepository } from '../../application/ports/ProductRepository';
import { Product } from '../../domain/Product';

const toProduct = (r: any) => Product.restore({
  id: r.id, name: r.name, description: r.description,
  priceKopecks: Number(r.price_kopecks), currency: r.currency, stock: r.stock, createdAt: r.created_at,
});

export class PgProductRepository implements ProductRepository {
  constructor(private readonly db: Database) {}

  async insert(p: Product) {
    await this.db.query(
      `INSERT INTO products (id, name, description, price_kopecks, currency, stock, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [p.id, p.name, p.description, p.priceKopecks, p.currency, p.stock, p.createdAt]);
  }
  async update(p: Product) {
    await this.db.query(
      `UPDATE products SET name=$2, description=$3, price_kopecks=$4, stock=$5 WHERE id=$1`,
      [p.id, p.name, p.description, p.priceKopecks, p.stock]);
  }
  async findById(id: string) {
    const rows = await this.db.query('SELECT * FROM products WHERE id = $1', [id]);
    return rows[0] ? toProduct(rows[0]) : null;
  }
  async findByIds(ids: string[]) {
    if (!ids.length) return [];
    return (await this.db.query('SELECT * FROM products WHERE id = ANY($1::uuid[])', [ids])).map(toProduct);
  }
  async findByIdsForUpdate(ids: string[]) {
    if (!ids.length) return [];
    return (await this.db.query(
      'SELECT * FROM products WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [ids])).map(toProduct);
  }
  async list() {
    return (await this.db.query('SELECT * FROM products ORDER BY created_at, id')).map(toProduct);
  }
}
