import { randomUUID } from 'crypto';
import { restockProduct, reserveStock, Product } from '../../domain/catalog/product';
import { ProductRepository } from '../../domain/catalog/productRepository';
import { NotFoundError, ValidationError } from '../../domain/shared/errors';

export interface AdjustStockCommand {
  readonly productId: string;
  /** Positive number to add (incoming stock), or negative to reserve. */
  readonly delta: number;
}

/** Admin use case: adjust a product's stock by `delta` (can be negative). */
export class AdjustStockUseCase {
  constructor(private readonly products: ProductRepository) {}

  async execute(command: AdjustStockCommand): Promise<Product> {
    if (!Number.isInteger(command.delta) || command.delta === 0) {
      throw new ValidationError('delta must be a non-zero integer');
    }
    const product = await this.products.findById(command.productId);
    if (!product) throw new NotFoundError('Product', command.productId);

    const updated = command.delta > 0
      ? restockProduct(product, command.delta)
      : reserveStock(product, -command.delta);
    return this.products.save(updated);
  }
}
