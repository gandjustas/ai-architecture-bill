/**
 * Базовые доменные ошибки. Не знают ничего про HTTP: отображение
 * в коды ответа делает HTTP-адаптер.
 */
export abstract class DomainError extends Error {
  abstract readonly kind: 'validation' | 'not_found' | 'conflict' | 'forbidden' | 'unauthorized' | 'payment_failed' | 'external_failure';

  constructor(
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationError extends DomainError {
  readonly kind = 'validation' as const;
}

export class NotFoundError extends DomainError {
  readonly kind = 'not_found' as const;
}

export class ConflictError extends DomainError {
  readonly kind = 'conflict' as const;
}

export class ForbiddenError extends DomainError {
  readonly kind = 'forbidden' as const;
}

export class UnauthorizedError extends DomainError {
  readonly kind = 'unauthorized' as const;
}

export class PaymentFailedError extends DomainError {
  readonly kind = 'payment_failed' as const;
}

/** Внешний провайдер (платёжный шлюз и т.п.) не смог выполнить операцию. */
export class ExternalServiceError extends DomainError {
  readonly kind = 'external_failure' as const;
}
