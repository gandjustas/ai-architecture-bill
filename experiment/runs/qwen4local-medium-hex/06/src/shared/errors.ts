/**
 * Shared kernel: базовые ошибки приложения.
 * Чисто доменные/прикладные ошибки — не зависят от Express, PostgreSQL и внешних библиотек.
 */
export class AppError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 500,
    public readonly code: string = 'INTERNAL_ERROR'
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** Неверные входные данные запроса. */
export class ValidationError extends AppError {
  constructor(message: string) {
    super(message, 400, 'VALIDATION_ERROR');
  }
}

/** Пользователь не аутентифицирован. */
export class UnauthorizedError extends AppError {
  constructor(message = 'Требуется авторизация') {
    super(message, 401, 'UNAUTHORIZED');
  }
}

/** Недостаточно прав. */
export class ForbiddenError extends AppError {
  constructor(message = 'Доступ запрещён') {
    super(message, 403, 'FORBIDDEN');
  }
}

/** Объект не найден. */
export class NotFoundError extends AppError {
  constructor(message = 'Объект не найден') {
    super(message, 404, 'NOT_FOUND');
  }
}

/** Конфликт состояния (дубликат, недоступный ресурс). */
export class ConflictError extends AppError {
  constructor(message: string) {
    super(message, 409, 'CONFLICT');
  }
}

/** Нарушение бизнес-правила домена. */
export class DomainError extends AppError {
  constructor(message: string) {
    super(message, 422, 'DOMAIN_ERROR');
  }
}
