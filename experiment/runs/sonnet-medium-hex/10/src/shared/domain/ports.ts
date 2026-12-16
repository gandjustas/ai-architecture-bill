// Общие порты (shared kernel). Реализации — в инфраструктуре.
import { ValidationError } from './errors';

export interface IdGenerator { next(): string; }
export interface Clock { now(): Date; }

/** Выполняет действие атомарно; репозитории внутри участвуют в той же транзакции. */
export interface TransactionManager {
  run<T>(work: () => Promise<T>): Promise<T>;
}

export interface DomainEvent {
  readonly type: string;
  readonly occurredAt: Date;
}

export type EventHandler<E extends DomainEvent = DomainEvent> = (event: E) => Promise<void>;

export interface EventPublisher { publish(event: DomainEvent): Promise<void>; }
export interface EventSubscriber { subscribe<E extends DomainEvent>(type: string, handler: EventHandler<E>): void; }

/** customer - покупатель; manager - видит все заказы; support - видит платежи; admin - полный доступ. */
export type Role = 'customer' | 'manager' | 'support' | 'admin';
export const STAFF_ROLES: readonly Role[] = ['manager', 'support', 'admin'];

/** Кто выполняет действие. Передаётся из HTTP-слоя в use case. */
export interface Actor {
  userId: string;
  role: Role;
  /** Регион пользователя (у сотрудников обязателен, у покупателя может быть пустым). */
  region: string | null;
}

/** Целое число копеек. */
export function assertKopecks(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError(`${field}: ожидается неотрицательное целое число копеек`);
  }
}
