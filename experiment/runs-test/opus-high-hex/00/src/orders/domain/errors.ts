import { ConflictError, NotFoundError } from '../../shared/domain/errors';

export class OrderNotFoundError extends NotFoundError {
  constructor(orderId: string) {
    super('order_not_found', `Order ${orderId} not found`, { orderId });
  }
}

export class OrderStatusConflictError extends ConflictError {
  constructor(code: string, message: string, status: string) {
    super(code, message, { status });
  }
}

export class EmptyCartError extends ConflictError {
  constructor() {
    super('cart_empty', 'Cart is empty');
  }
}

export class ProductUnavailableError extends NotFoundError {
  constructor(productId: string) {
    super('product_not_found', `Product ${productId} not found`, { productId });
  }
}

export class OutOfStockError extends ConflictError {
  constructor(productId: string, requested: number, available: number) {
    super('insufficient_stock', `Not enough stock for product ${productId}`, { productId, requested, available });
  }
}
