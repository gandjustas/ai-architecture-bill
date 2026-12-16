/** Порты, общие для всех use case'ов. Реализации — в инфраструктуре. */

export interface TransactionManager {
  /** Выполняет fn атомарно. Вложенные вызовы присоединяются к внешней транзакции. */
  run<T>(fn: () => Promise<T>): Promise<T>;
}

export interface IdGenerator {
  next(): string;
}

export interface Clock {
  now(): Date;
}
