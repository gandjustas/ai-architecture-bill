import { ConflictError, ValidationError } from '../../../shared/domain/errors';

export class EmptyCartError extends ConflictError {
  constructor(message = 'Cart is empty') {
    super(message);
  }
}

export class EmptyOrderError extends ValidationError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, details);
  }
}

export class ProductUnavailableError extends ConflictError {
  constructor(productId: string) {
    super('One or more products from the cart are no longer available', { productId });
  }
}

export class InsufficientStockError extends ConflictError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, details);
  }
}

export class InvalidOrderTransitionError extends ConflictError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, details);
  }
}

export class MixedCurrenciesError extends ConflictError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, details);
  }
}
