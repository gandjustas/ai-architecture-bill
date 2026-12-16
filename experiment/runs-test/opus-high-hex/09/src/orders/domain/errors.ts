import { ConflictError, ExternalServiceError, ForbiddenError, NotFoundError } from '../../shared/domain/errors';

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

/** Отмену оплаченного заказа нельзя завершить: провайдер не вернул деньги. */
export class RefundFailedError extends ExternalServiceError {
  constructor(orderId: string, reason: string) {
    super('refund_failed', `Refund for order ${orderId} failed: ${reason}`, { orderId, reason });
  }
}

/** В одном заказе (и в корзине) нельзя смешивать товары в разных валютах. */
export class MixedCurrenciesError extends ConflictError {
  constructor(currencies: readonly string[]) {
    super('mixed_currencies', `Products in different currencies cannot be combined in one order: ${currencies.join(', ')}`, {
      currencies,
    });
  }
}

export class OrderCancellationForbiddenError extends ForbiddenError {
  constructor(orderId: string) {
    super('order_cancel_forbidden', 'Only the customer or an administrator can cancel this order', { orderId });
  }
}

export class OrderAssemblyForbiddenError extends ForbiddenError {
  constructor() {
    super('forbidden', 'Only managers and administrators can start order assembly');
  }
}

export class OrderDeliveryForbiddenError extends ForbiddenError {
  constructor() {
    super('forbidden', 'Only administrators can mark orders as delivered');
  }
}

/** Платёж больше остатка к оплате: переплата запрещена. */
export class OrderOverpaymentError extends ConflictError {
  constructor(orderId: string, amountKopecks: number, remainingKopecks: number) {
    super('overpayment', 'Payment exceeds the remaining order balance', { orderId, amountKopecks, remainingKopecks });
  }
}
