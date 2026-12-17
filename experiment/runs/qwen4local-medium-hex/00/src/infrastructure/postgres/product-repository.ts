import { Pool } from 'pg';
import { Product, ProductSnapshot } from '../../../contexts/catalog/domain/product';
import { ProductRepository } from '../../../contexts/catalog/application/ports';

interface ProductRow {
  id: string;
  name: string;
  description: string | null;
  price_kopecks: string; // pg отдаёт BIGINT как строку
  stock: number;
  active: boolean;
  created_at: Date;
}

function toSnapshot(row: ProductRow): ProductSnapshot {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    priceKopecks: Number(row.price_kopecks),
    stock: row.stock,
    active: row.active,
    createdAt: row.created_at,
  };
}

/** Infrastructure: реализация порта ProductRepository поверх PostgreSQL. */
export class PgProductRepository implements ProductRepository {
  constructor(private readonly pool: Pool) {}

  async findById(id: string): Promise<Product | null> {
    const { rows } = await this.pool.query<ProductRow>('SELECT * FROM products WHERE id = $1', [id]);
    return rows[0] ? Product.restore(toSnapshot(rows[0])) : null;
  }

  async findAll(): Promise<Product[]> {
    const { rows } = await this.pool.query<ProductRow>('SELECT * FROM products ORDER BY name');
    return rows.map((row) => Product.restore(toSnapshot(row)));
  }

  async save(product: Product): Promise<void> {
    await this.pool.query(
      `INSERT INTO products (id, name, description, price_kopecks, stock, active, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         description = EXCLUDED.description,
         price_kopecks = EXCLUDED.price_kopecks,
         stock = EXCLUDED.stock,
         active = EXCLUDED.active`,
      [
        product.id,
        product.name,
        product.description,
        product.priceKopecks,
        product.stock,
        product.active,
        product.createdAt,
      ]
    );
  }
}
