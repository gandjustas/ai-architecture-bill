import type { ProductsRepository } from '../ports/productRepository.js';
import type { Product } from '../domain/product.js';

export class ListProducts {
  constructor(private readonly deps: { products: ProductsRepository }) {}

  async execute(): Promise<Product[]> {
    return this.deps.products.findAll();
  }
}
