/**
 * Базовые ошибки домена и прикладного слоя.
 * Ничего не знают про HTTP: в коды ответа их переводит HTTP-адаптер.
 */
export type DomainErrorKind = 'validation' | 'not_found' | 'conflict' | 'forbidden' | 'unauthorized';

export abstract class DomainError extends Error {
  abstract readonly kind: DomainErrorKind;

  protected constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationError extends DomainError {
  override readonly kind = 'validation';
  constructor(message: string, code = 'VALIDATION_FAILED') {
    super(message, code);
  }
}

export class NotFoundError extends DomainError {
  override readonly kind = 'not_found';
  constructor(message: string, code = 'NOT_FOUND') {
    super(message, code);
  }
}

export class ConflictError extends DomainError {
  override readonly kind = 'conflict';
  constructor(message: string, code = 'CONFLICT') {
    super(message, code);
  }
}

export class ForbiddenError extends DomainError {
  override readonly kind = 'forbidden';
  constructor(message: string, code = 'FORBIDDEN') {
    super(message, code);
  }
}

export class UnauthorizedError extends DomainError {
  override readonly kind = 'unauthorized';
  constructor(message: string, code = 'UNAUTHORIZED') {
    super(message, code);
  }
}
