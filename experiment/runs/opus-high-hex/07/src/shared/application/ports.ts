/**
 * Общие порты прикладного слоя. Реализации живут в src/platform.
 */

/**
 * Единица работы. Все обращения к репозиториям внутри work выполняются
 * в одной транзакции; вложенный вызов присоединяется к внешней транзакции.
 */
export interface TransactionManager {
  runInTransaction<T>(work: () => Promise<T>): Promise<T>;
  /**
   * Выполнить внешнее побочное действие (например, отправку уведомления) только после
   * успешной фиксации текущей транзакции; при откате действие отбрасывается.
   * Вне транзакции действие выполняется сразу. Ошибки действия логируются и не влияют на транзакцию.
   */
  afterCommit(action: () => Promise<void>): void;
}

export interface Clock {
  now(): Date;
}

export interface IdGenerator {
  newId(): string;
}

/** Интеграционное событие, которым обмениваются ограниченные контексты. */
export interface IntegrationEvent {
  readonly type: string;
  readonly occurredAt: Date;
}

export type EventHandler<E extends IntegrationEvent> = (event: E) => Promise<void>;

export interface EventPublisher {
  publish(event: IntegrationEvent): Promise<void>;
}

export interface EventSubscriber {
  subscribe<E extends IntegrationEvent>(type: E['type'], handler: EventHandler<E>): void;
}

export type { Page } from '../domain/Page';
