import { NotFoundError } from '../../../shared/errors';
import { requireUuid } from '../../../shared/validation';
import { ProductRepository } from '../domain/ports';
import { Product, validateProductPatch } from '../domain/product';

/** Use case: change title, price or stock of an existing product (admin). */
export class UpdateProduct {
  constructor(private readonly products: ProductRepository) {}

  async execute(id: unknown, raw: unknown): Promise<Product> {
    const productId = requireUuid(id, 'productId');
    const patch = validateProductPatch((raw ?? {}) as Record<string, unknown>);
    const product = await this.products.update(productId, patch);
    if (!product) {
      throw new NotFoundError('product not found');
    }
    return product;
  }
}
