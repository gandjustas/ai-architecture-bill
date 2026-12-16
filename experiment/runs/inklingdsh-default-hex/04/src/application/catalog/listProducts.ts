import { Product } from '../../domain/catalog/product';
import { ProductRepository } from '../../domain/catalog/productRepository';

export class ListProductsUseCase {
  constructor(private readonly products: ProductRepository) {}

  async execute(): Promise<Product[]> {
    return this.products.findAll();
  }
}
