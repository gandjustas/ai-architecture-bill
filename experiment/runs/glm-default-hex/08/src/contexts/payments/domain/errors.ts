import { ConflictError, ValidationError } from '../../../shared/domain/errors';

/** Thrown by a gateway when the provider refuses the transaction. */
export class PaymentDeclinedError extends ConflictError {
  constructor(reason: string) {
    super(`Payment declined: ${reason}`, { reason });
  }
}

/** Thrown when the payment instrument data itself is malformed. */
export class InvalidCardError extends ValidationError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, details);
  }
}

export class InvalidPaymentTransitionError extends ConflictError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, details);
  }
}

/** Thrown when a refund is requested for an order without a successful payment. */
export class RefundNotPossibleError extends ConflictError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, details);
  }
}

/** Thrown when a payment amount is below the per-currency minimum. */
export class PaymentBelowMinimumError extends ConflictError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, details);
  }
}

/** Thrown when a payment would make the order's paid sum exceed its total. */
export class OverpaymentError extends ConflictError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, details);
  }
}
