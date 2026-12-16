import { ConflictError, NotFoundError } from '../../shared/domain/errors';

export class ProductNotFoundError extends NotFoundError {
  constructor(readonly productId: string) {
    super('product_not_found', `Product ${productId} not found`, { productId });
  }
}

export class InsufficientStockError extends ConflictError {
  constructor(
    readonly productId: string,
    readonly requested: number,
    readonly available: number,
  ) {
    super('insufficient_stock', `Not enough stock for product ${productId}`, { productId, requested, available });
  }
}
