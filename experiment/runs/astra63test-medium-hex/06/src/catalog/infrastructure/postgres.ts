import type { Pool, PoolClient } from "pg";
import type { Product, ProductsRepository } from "../ports.js";
const fields = 'id,name,price_kopecks AS "priceKopecks",stock,currency';
export class PgProducts implements ProductsRepository {
  constructor(private db: Pool | PoolClient) {}
  async create(p: Omit<Product, "id">) {
    return (
      await this.db.query<Product>(
        "INSERT INTO products(name,price_kopecks,stock,currency) VALUES($1,$2,$3,$4) RETURNING " +
          fields,
        [p.name, p.priceKopecks, p.stock, p.currency],
      )
    ).rows[0];
  }
  async list() {
    return (
      await this.db.query<Product>(
        "SELECT " + fields + " FROM products ORDER BY id",
      )
    ).rows;
  }
  async get(id: number, lock: boolean) {
    return (
      await this.db.query<Product>(
        "SELECT " +
          fields +
          " FROM products WHERE id=$1" +
          (lock ? " FOR UPDATE" : ""),
        [id],
      )
    ).rows[0];
  }
  async setStock(id: number, stock: number) {
    await this.db.query("UPDATE products SET stock=$2 WHERE id=$1", [
      id,
      stock,
    ]);
  }
}
