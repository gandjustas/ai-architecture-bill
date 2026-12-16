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
