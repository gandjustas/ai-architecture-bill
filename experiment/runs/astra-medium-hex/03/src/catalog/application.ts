import { Failure } from '../shared/errors';
import { Inventory, Product, Quantity, Line } from './contracts';
export interface ProductRepository {
  list(): Promise<Product[]>;
  find(id: string): Promise<Product | null>;
  take(item: Quantity): Promise<Product | null>;
  putBack(item: Quantity): Promise<void>;
}
export class Catalog implements Inventory {
  constructor(private repo: ProductRepository) {}
  list() { return this.repo.list(); }
  async ensureExists(id: string) {
    if (!await this.repo.find(id)) throw new Failure('missing', 'Товар не найден');
  }
  async reserve(items: Quantity[]) {
    const lines: Line[] = [];
    for (const item of sorted(items)) {
      const product = await this.repo.take(item);
      if (!product) throw new Failure('conflict', 'Недостаточный остаток товара ' + item.productId);
      lines.push({ ...item, name: product.name, priceKopecks: product.priceKopecks, currency: product.currency });
    }
    return lines;
  }
  async release(items: Quantity[]) {
    for (const item of sorted(items)) await this.repo.putBack(item);
  }
}
function sorted(items: Quantity[]) {
  return [...items].sort((a,b) => a.productId.localeCompare(b.productId));
}
