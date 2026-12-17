import { Product } from '../../domain/product';
import { ProductRepository } from '../ports';

/** Use case: список товаров каталога. */
export class ListProducts {
  constructor(private readonly products: ProductRepository) {}

  async execute(): Promise<Product[]> {
    return this.products.findAll();
  }
}
