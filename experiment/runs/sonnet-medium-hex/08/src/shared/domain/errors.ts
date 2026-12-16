export class DomainError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message);
    this.name = new.target.name;
  }
}
export class ValidationError extends DomainError {
  constructor(message: string) { super(message, 'VALIDATION'); }
}
export class UnauthorizedError extends DomainError {
  constructor(message = 'Требуется аутентификация') { super(message, 'UNAUTHORIZED'); }
}
export class ForbiddenError extends DomainError {
  constructor(message = 'Доступ запрещён') { super(message, 'FORBIDDEN'); }
}
export class NotFoundError extends DomainError {
  constructor(message = 'Не найдено') { super(message, 'NOT_FOUND'); }
}
export class ConflictError extends DomainError {
  constructor(message: string) { super(message, 'CONFLICT'); }
}
