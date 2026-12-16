import { AppError } from '../shared/errors';
import { validateProduct, type Product } from './domain';
import type { CatalogRepository } from './ports';

export class Catalog {
  constructor(private readonly repository: CatalogRepository, private readonly newId: () => string) {}

  list(): Promise<Product[]> {
    return this.repository.list();
  }

  async create(input: Omit<Product, 'id'>): Promise<Product> {
    const product = validateProduct({ ...input, id: this.newId() });
    await this.repository.insert(product);
    return product;
  }
}

export class Inventory {
  constructor(private readonly repository: CatalogRepository) {}

  product(id: string): Promise<Product | null> {
    return this.repository.find(id);
  }

  products(ids: string[]): Promise<Product[]> {
    return this.repository.findMany(ids);
  }

  async reserve(id: string, quantity: number): Promise<Product> {
    const product = await this.repository.takeStock(id, quantity);
    if (!product) throw new AppError('INSUFFICIENT_STOCK', `Insufficient stock for product ${id}`);
    return product;
  }

  release(id: string, quantity: number): Promise<void> {
    return this.repository.returnStock(id, quantity);
  }
}
