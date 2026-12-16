/** Технические порты, общие для всех контекстов. Реализации — в shared/infrastructure. */

export interface IdGenerator {
  next(): string;
}

export interface Clock {
  now(): Date;
}

/**
 * Единица работы. Всё, что выполняется внутри `run`, фиксируется атомарно.
 * Вложенные вызовы присоединяются к уже открытой транзакции.
 */
export interface TransactionRunner {
  run<T>(work: () => Promise<T>): Promise<T>;
  /**
   * Выполнить действие только после успешной фиксации текущей транзакции
   * (например, отправить уведомление). Вне транзакции выполняется сразу.
   * Ошибки действия не влияют на уже зафиксированные данные.
   */
  afterCommit(action: () => Promise<void>): Promise<void>;
}
