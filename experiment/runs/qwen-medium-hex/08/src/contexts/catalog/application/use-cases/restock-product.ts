import { NotFoundError, ValidationError } from '../../../../shared/domain/errors';
import { ProductRepository } from '../ports/product-repository';

export class RestockProduct {
  constructor(private readonly products: ProductRepository) {}

  async execute(input: { productId: string; quantity: number }): Promise<void> {
    if (!Number.isSafeInteger(input.quantity) || input.quantity <= 0) {
      throw new ValidationError('Quantity must be a positive integer');
    }
    const updated = await this.products.addStock(input.productId, input.quantity);
    if (!updated) {
      throw new NotFoundError('Product not found');
    }
  }
}
