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
}
