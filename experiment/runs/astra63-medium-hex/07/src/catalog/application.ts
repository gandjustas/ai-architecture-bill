import { Failure, positive, currency } from '../shared';
import type { Actor } from '../users/api';
import type { Catalog, Inventory, NewProduct, Product } from './api';

export interface ProductRepository {
  list(): Promise<Product[]>;
  insert(product: NewProduct): Promise<Product>;
  lock(id: string): Promise<Product | undefined>;
  adjust(id: string, delta: number): Promise<void>;
}

export class Products implements Catalog, Inventory {
  constructor(private repo: ProductRepository) {}
  list() { return this.repo.list(); }
  async create(actor: Actor, input: NewProduct) {
    if (actor.role !== 'admin') throw new Failure('forbidden', 'Требуется администратор');
    const name = input.name.trim();
    if (!name || name.length > 200 || !Number.isInteger(input.stock) || input.stock < 0 || input.stock > 2147483647)
      throw new Failure('invalid', 'Проверьте название и остаток');
    return this.repo.insert({ name, price: positive(input.price), currency: currency(input.currency), stock: input.stock });
  }
  private async available(id: string, quantity: number) {
    positive(quantity);
    const product = await this.repo.lock(id);
    if (!product) throw new Failure('missing', 'Товар не найден');
    if (product.stock < quantity) throw new Failure('conflict', 'Недостаточно товара — ' + product.name);
    return product;
  }
  async check(id: string, quantity: number) { await this.available(id, quantity); }
  async reserve(id: string, quantity: number) {
    const product = await this.available(id, quantity);
    await this.repo.adjust(id, -quantity);
    return { ...product, stock: product.stock - quantity };
  }
  restore(id: string, quantity: number) { return this.repo.adjust(id, positive(quantity)); }
}
