import { Product } from '../../domain/product';
import { ProductRepository } from '../ports/product-repository';

export class ListProducts {
  constructor(private readonly products: ProductRepository) {}

  execute(): Promise<Product[]> {
    return this.products.list();
  }
}
