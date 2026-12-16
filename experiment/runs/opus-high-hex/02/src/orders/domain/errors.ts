import { ConflictError, NotFoundError, ValidationError } from '../../shared/domain/errors';

export class EmptyCartError extends ValidationError {
  constructor() {
    super('Cart is empty', 'CART_EMPTY');
  }
}

export class EmptyOrderError extends ValidationError {
  constructor() {
    super('Order must contain at least one item', 'ORDER_EMPTY');
  }
}

export class OrderNotFoundError extends NotFoundError {
  constructor(orderId: string) {
    super(`Order ${orderId} not found`, 'ORDER_NOT_FOUND');
  }
}

export class UnknownProductError extends NotFoundError {
  constructor(productId: string) {
    super(`Product ${productId} not found`, 'PRODUCT_NOT_FOUND');
  }
}

export class QuantityExceedsStockError extends ConflictError {
  constructor(productId: string, available: number) {
    super(`Only ${available} item(s) of product ${productId} are in stock`, 'INSUFFICIENT_STOCK');
  }
}

export class OrderNotCancellableError extends ConflictError {
  constructor(orderId: string, status: string) {
    super(`Order ${orderId} cannot be cancelled in status "${status}"`, 'ORDER_NOT_CANCELLABLE');
  }
}

export class OrderAlreadyDeliveredError extends ConflictError {
  constructor(orderId: string) {
    super(`Order ${orderId} has already been delivered and cannot be cancelled`, 'ORDER_ALREADY_DELIVERED');
  }
}

export class OrderNotDeliverableError extends ConflictError {
  constructor(orderId: string, status: string) {
    super(`Order ${orderId} cannot be marked as delivered in status "${status}"`, 'ORDER_NOT_DELIVERABLE');
  }
}

export class OrderAlreadyPaidError extends ConflictError {
  constructor(orderId: string) {
    super(`Order ${orderId} is already paid`, 'ORDER_ALREADY_PAID');
  }
}

export class OrderNotPayableError extends ConflictError {
  constructor(orderId: string, status: string) {
    super(`Order ${orderId} cannot be paid in status "${status}"`, 'ORDER_NOT_PAYABLE');
  }
}

export class PaymentAmountMismatchError extends ConflictError {
  constructor(orderId: string) {
    super(`Paid amount does not match the total of order ${orderId}`, 'PAYMENT_AMOUNT_MISMATCH');
  }
}
