import { ConflictError, ValidationError } from '../../../shared/domain/errors';

/** Thrown by the payment gateway port when the bank/processor declines a charge. */
export class PaymentDeclinedError extends ConflictError {
  constructor(reason: string) {
    super(`Payment declined: ${reason}`, { reason });
  }
}

/** Thrown when the card data itself is malformed. */
export class InvalidCardError extends ValidationError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, details);
  }
}
