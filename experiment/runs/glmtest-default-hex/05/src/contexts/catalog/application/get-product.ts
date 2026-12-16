import { NotFoundError } from '../../../shared/errors';
import { requireUuid } from '../../../shared/validation';
import { ProductRepository } from '../domain/ports';
import { Product } from '../domain/product';

/** Use case: read a single product. */
export class GetProduct {
  constructor(private readonly products: ProductRepository) {}

  async execute(id: unknown): Promise<Product> {
    const productId = requireUuid(id, 'productId');
    const product = await this.products.findById(productId);
    if (!product) {
      throw new NotFoundError('product not found');
    }
    return product;
  }
}
