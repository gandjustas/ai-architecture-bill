import { randomUUID } from 'node:crypto';
import { Product, validateNewProduct } from '../domain/product';
import { ProductRepository, StockItem } from './ports';

export class ListProducts {
  constructor(private readonly products: ProductRepository) {}

  execute(): Promise<Product[]> {
    return this.products.list();
  }
}

export class CreateProduct {
  constructor(private readonly products: ProductRepository) {}

  async execute(input: {
    name: unknown;
    priceKopecks: unknown;
    currency?: unknown;
    stock: unknown;
  }): Promise<Product> {
    const data = validateNewProduct(input);
    const product: Product = { id: randomUUID(), ...data, createdAt: new Date() };
    await this.products.create(product);
    return product;
  }
}

export class GetProductsByIds {
  constructor(private readonly products: ProductRepository) {}

  execute(ids: string[]): Promise<Product[]> {
    return this.products.findByIds(ids);
  }
}

export class ReserveStock {
  constructor(private readonly products: ProductRepository) {}

  execute(items: StockItem[]): Promise<void> {
    return this.products.reserveStock(items);
  }
}

export class ReleaseStock {
  constructor(private readonly products: ProductRepository) {}

  execute(items: StockItem[]): Promise<void> {
    return this.products.releaseStock(items);
  }
}
