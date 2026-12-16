import { ConflictError, ExternalServiceError, ForbiddenError, NotFoundError, PaymentFailedError } from '../../shared/domain/errors';

export class PaymentOrderNotFoundError extends NotFoundError {
  constructor(orderId: string) {
    super('order_not_found', `Order ${orderId} not found`, { orderId });
  }
}

export class PaymentNotFoundError extends NotFoundError {
  constructor(paymentId: string) {
    super('payment_not_found', `Payment ${paymentId} not found`, { paymentId });
  }
}

export class OrderNotPayableError extends ConflictError {
  constructor(orderId: string, status: string) {
    super('order_not_payable', `Order in status "${status}" cannot be paid`, { orderId, status });
  }
}

export class PaymentNotPendingError extends ConflictError {
  constructor(paymentId: string, status: string) {
    super('payment_not_pending', `Payment in status "${status}" cannot be completed`, { paymentId, status });
  }
}

/** Покупатель ещё не подтвердил платёж на стороне провайдера. */
export class PaymentNotApprovedError extends ConflictError {
  constructor(paymentId: string, approvalUrl: string | null) {
    super('payment_not_approved', 'Payment has not been approved by the payer yet', { paymentId, approvalUrl });
  }
}

export class PaymentDeclinedError extends PaymentFailedError {
  constructor(paymentId: string, reason: string) {
    super('payment_declined', `Payment was declined: ${reason}`, { paymentId, reason });
  }
}

export class PaymentNotRefundableError extends ConflictError {
  constructor(paymentId: string, status: string) {
    super('payment_not_refundable', `Payment in status "${status}" cannot be refunded`, { paymentId, status });
  }
}

/** Провайдер отказал в возврате денег. */
export class RefundFailedError extends ExternalServiceError {
  constructor(paymentId: string, reason: string) {
    super('refund_failed', `Refund was rejected by the payment provider: ${reason}`, { paymentId, reason });
  }
}

export class RefundForbiddenError extends ForbiddenError {
  constructor(paymentId: string) {
    super('refund_forbidden', 'Not allowed to refund this payment', { paymentId });
  }
}

/** Сумма заказа меньше минимальной суммы оплаты для его валюты. */
export class OrderAmountBelowMinimumError extends ConflictError {
  constructor(orderId: string, amountKopecks: number, currency: string, minimumKopecks: number) {
    super('order_amount_below_minimum', `Order amount is below the minimum payment of ${minimumKopecks / 100} ${currency}`, {
      orderId,
      amountKopecks,
      currency,
      minimumKopecks,
    });
  }
}

/** Платёж больше остатка к оплате заказа: переплата запрещена. */
export class PaymentExceedsBalanceError extends ConflictError {
  constructor(orderId: string, amountKopecks: number, remainingKopecks: number) {
    super('payment_exceeds_balance', 'Payment amount exceeds the remaining order balance', { orderId, amountKopecks, remainingKopecks });
  }
}

/** Сумма возврата больше того, что ещё можно вернуть по платежу. */
export class RefundExceedsPaymentError extends ConflictError {
  constructor(paymentId: string, amountKopecks: number, refundableKopecks: number) {
    super('refund_exceeds_payment', 'Refund exceeds the refundable amount of the payment', { paymentId, amountKopecks, refundableKopecks });
  }
}
