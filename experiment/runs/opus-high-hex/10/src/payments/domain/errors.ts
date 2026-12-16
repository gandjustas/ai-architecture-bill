import { ConflictError, NotFoundError, ValidationError } from '../../shared/domain/errors';

export class InvalidCardError extends ValidationError {
  constructor(message: string, code = 'INVALID_CARD') {
    super(message, code);
  }
}

export class PayableOrderNotFoundError extends NotFoundError {
  constructor(orderId: string) {
    super(`Order ${orderId} not found`, 'ORDER_NOT_FOUND');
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

export class OrderBelowMinimumAmountError extends ConflictError {
  constructor(orderId: string, minimumMinor: number, currency: string) {
    super(
      `Order ${orderId} cannot be paid: its total is below the minimum of ${minimumMinor} ${currency} (minor units)`,
      'ORDER_BELOW_MINIMUM_PAYMENT',
    );
  }
}

/** Переплата запрещена: платёж не может быть больше неоплаченного остатка заказа. */
export class PaymentExceedsOutstandingError extends ConflictError {
  constructor(orderId: string, amountMinor: number, outstandingMinor: number, currency: string) {
    super(
      `Payment of ${amountMinor} ${currency} exceeds the outstanding amount ${outstandingMinor} ${currency} of order ${orderId} (minor units)`,
      'PAYMENT_EXCEEDS_OUTSTANDING',
    );
  }
}

export class PaymentNotFoundError extends NotFoundError {
  constructor(paymentId: string) {
    super(`Payment ${paymentId} not found`, 'PAYMENT_NOT_FOUND');
  }
}

export class PaymentNotPendingError extends ConflictError {
  constructor(paymentId: string, status: string) {
    super(`Payment ${paymentId} is already ${status}`, 'PAYMENT_NOT_PENDING');
  }
}

export class PaymentNotCapturableError extends ConflictError {
  constructor(paymentId: string) {
    super(`Payment ${paymentId} does not require confirmation`, 'PAYMENT_NOT_CAPTURABLE');
  }
}

export class PaymentNotRefundableError extends ConflictError {
  constructor(paymentId: string, status: string) {
    super(`Payment ${paymentId} cannot be refunded in status "${status}"`, 'PAYMENT_NOT_REFUNDABLE');
  }
}

export class RefundExceedsPaymentError extends ConflictError {
  constructor(paymentId: string, refundMinor: number, refundableMinor: number) {
    super(
      `Refund of ${refundMinor} exceeds the ${refundableMinor} still refundable on payment ${paymentId} (minor units)`,
      'REFUND_EXCEEDS_PAYMENT',
    );
  }
}

/** Вернуть по заказу больше, чем осталось на его успешных платежах, нельзя. */
export class RefundExceedsPaidError extends ConflictError {
  constructor(orderId: string, refundMinor: number, refundableMinor: number, currency: string) {
    super(
      `Refund of ${refundMinor} ${currency} exceeds the ${refundableMinor} ${currency} still refundable on payments of order ${orderId} (minor units)`,
      'REFUND_EXCEEDS_PAID',
    );
  }
}

export class RefundFailedError extends ConflictError {
  constructor(orderId: string, reason: string) {
    super(`Refund for order ${orderId} was rejected by the payment provider: ${reason}`, 'REFUND_FAILED');
  }
}

export class PayPalNotApprovedError extends ConflictError {
  constructor(paymentId: string) {
    super(`Payment ${paymentId} has not been approved by the buyer in PayPal yet`, 'PAYPAL_NOT_APPROVED');
  }
}
