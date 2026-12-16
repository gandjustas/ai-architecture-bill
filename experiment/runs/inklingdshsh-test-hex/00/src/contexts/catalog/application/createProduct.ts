import {
  assertValidPrice,
  assertValidProductName,
  assertValidStock,
  type Product,
} from '../domain/product.js';
import type { ProductsRepository } from '../ports/productRepository.js';

export interface CreateProductDeps {
  products: ProductsRepository;
}

export class CreateProduct {
  constructor(private readonly deps: CreateProductDeps) {}

  async execute(input: { name: unknown; priceKopecks: unknown; stock: unknown }): Promise<Product> {
    assertValidProductName(input.name);
    assertValidPrice(input.priceKopecks);
    assertValidStock(input.stock);

    return this.deps.products.create({
      name: input.name.trim(),
      priceKopecks: input.priceKopecks,
      stock: input.stock,
    });
  }
}
