/**
 * Domain errors. HTTP status codes are attached here so that
 * HTTP adapters can translate them without knowing use case internals.
 */

export class AppError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class BadRequestError extends AppError {
  constructor(message = 'Bad request') {
    super(message, 400, 'BAD_REQUEST');
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Unauthorized') {
    super(message, 401, 'UNAUTHORIZED');
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Forbidden') {
    super(message, 403, 'FORBIDDEN');
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Not found') {
    super(message, 404, 'NOT_FOUND');
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Conflict') {
    super(message, 409, 'CONFLICT');
  }
}

export class OutOfStockError extends AppError {
  constructor(productId: string) {
    super(`Product ${productId} is out of stock`, 409, 'OUT_OF_STOCK');
  }
}

export class PaymentDeclinedError extends AppError {
  constructor() {
    super('Payment declined', 402, 'PAYMENT_DECLINED');
  }
}