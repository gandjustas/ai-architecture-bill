import { ProductRepository } from '../domain/ports';
import { Product } from '../domain/product';

/** Use case: browse the catalog. */
export class ListProducts {
  constructor(private readonly products: ProductRepository) {}

  execute(): Promise<Product[]> {
    return this.products.list();
  }
}
