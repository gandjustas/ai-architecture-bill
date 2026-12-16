import { ProductRepository } from '../domain/ports';
import { Product, validateProductDraft } from '../domain/product';

/** Use case: add a new product to the catalog (admin). */
export class CreateProduct {
  constructor(private readonly products: ProductRepository) {}

  execute(raw: {
    title?: unknown;
    priceKopecks?: unknown;
    stock?: unknown;
  }): Promise<Product> {
    const draft = validateProductDraft(raw);
    return this.products.create(draft);
  }
}
