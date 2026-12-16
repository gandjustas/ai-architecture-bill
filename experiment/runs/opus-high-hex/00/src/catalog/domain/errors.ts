import { ConflictError, NotFoundError } from '../../shared/domain/errors';

export class ProductNotFoundError extends NotFoundError {
  constructor(productId: string) {
    super(`Product ${productId} not found`, 'PRODUCT_NOT_FOUND');
  }
}

export class InsufficientStockError extends ConflictError {
  constructor(
    readonly productId: string,
    readonly requested: number,
    readonly available: number,
  ) {
    super(
      `Not enough stock for product ${productId}: requested ${requested}, available ${available}`,
      'INSUFFICIENT_STOCK',
    );
  }
}
