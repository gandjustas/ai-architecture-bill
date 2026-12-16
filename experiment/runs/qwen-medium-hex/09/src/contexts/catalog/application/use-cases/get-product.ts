import { NotFoundError } from '../../../../shared/domain/errors';
import { Product } from '../../domain/product';
import { ProductRepository } from '../ports/product-repository';

export class GetProduct {
  constructor(private readonly products: ProductRepository) {}

  async execute(productId: string): Promise<Product> {
    const product = await this.products.findById(productId);
    if (!product) {
      throw new NotFoundError('Product not found');
    }
    return product;
  }
}
