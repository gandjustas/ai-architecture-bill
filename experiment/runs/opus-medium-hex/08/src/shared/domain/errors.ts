/**
 * Базовые доменные ошибки (shared kernel).
 * Не зависят ни от HTTP, ни от БД: адаптеры сами решают, как их отображать.
 */
export type ErrorKind =
  | 'VALIDATION'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'UNPROCESSABLE';

export class DomainError extends Error {
  constructor(
    public readonly kind: ErrorKind,
    message: string,
    public readonly code: string = kind,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationError extends DomainError {
  constructor(message: string, code?: string) {
    super('VALIDATION', message, code);
  }
}

export class UnauthorizedError extends DomainError {
  constructor(message: string, code?: string) {
    super('UNAUTHORIZED', message, code);
  }
}

export class ForbiddenError extends DomainError {
  constructor(message: string, code?: string) {
    super('FORBIDDEN', message, code);
  }
}

export class NotFoundError extends DomainError {
  constructor(message: string, code?: string) {
    super('NOT_FOUND', message, code);
  }
}

export class ConflictError extends DomainError {
  constructor(message: string, code?: string) {
    super('CONFLICT', message, code);
  }
}
