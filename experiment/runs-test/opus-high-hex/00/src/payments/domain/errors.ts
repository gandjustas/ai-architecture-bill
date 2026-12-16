import { ConflictError, NotFoundError, PaymentFailedError } from '../../shared/domain/errors';

export class PaymentOrderNotFoundError extends NotFoundError {
  constructor(orderId: string) {
    super('order_not_found', `Order ${orderId} not found`, { orderId });
  }
}

export class OrderNotPayableError extends ConflictError {
  constructor(orderId: string, status: string) {
    super('order_not_payable', `Order in status "${status}" cannot be paid`, { orderId, status });
  }
}

export class PaymentDeclinedError extends PaymentFailedError {
  constructor(paymentId: string, reason: string) {
    super('payment_declined', `Payment was declined: ${reason}`, { paymentId, reason });
  }
}
