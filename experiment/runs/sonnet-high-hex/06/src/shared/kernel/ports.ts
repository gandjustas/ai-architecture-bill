/** Общие порты, которыми пользуются use cases всех контекстов. Реализации - в shared/infrastructure. */

export interface IdGenerator {
  next(): string;
}

export interface Logger {
  error(message: string, error?: unknown): void;
}

export interface Clock {
  now(): Date;
}

/** Событие, опубликованное одним контекстом для других. Контракты событий лежат в public-events.ts контекста-автора. */
export interface DomainEvent {
  readonly type: string;
  readonly occurredAt: Date;
}

export type EventHandler<E extends DomainEvent> = (event: E) => Promise<void>;

export interface EventBus {
  publish(event: DomainEvent): Promise<void>;
  subscribe<E extends DomainEvent>(type: E['type'], handler: EventHandler<E>): void;
}

/**
 * Граница транзакции. Все репозитории, вызванные внутри work(), работают в одной транзакции.
 * Вложенный вызов присоединяется к уже открытой транзакции.
 */
export interface TransactionManager {
  run<T>(work: () => Promise<T>): Promise<T>;
}
