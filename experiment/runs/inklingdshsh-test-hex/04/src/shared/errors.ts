/** Domain-level errors. These carry an HTTP status code so the HTTP layer
 *  can translate them without knowing domain details. */
export class DomainError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode: number, code: string) {
    super(message);
    this.name = new.target.name;
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class ValidationError extends DomainError {
  constructor(message: string) {
    super(message, 400, 'validation_error');
  }
}

export class UnauthorizedError extends DomainError {
  constructor(message = 'unauthorized') {
    super(message, 401, 'unauthorized');
  }
}

export class ForbiddenError extends DomainError {
  constructor(message = 'forbidden') {
    super(message, 403, 'forbidden');
  }
}

export class NotFoundError extends DomainError {
  constructor(message = 'not found') {
    super(message, 404, 'not_found');
  }
}

export class ConflictError extends DomainError {
  constructor(message = 'conflict') {
    super(message, 409, 'conflict');
  }
}

export class PaymentError extends DomainError {
  constructor(message = 'payment failed') {
    super(message, 402, 'payment_failed');
  }
}
