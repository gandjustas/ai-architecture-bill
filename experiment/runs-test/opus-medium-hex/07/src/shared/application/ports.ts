/** Runs a unit of work atomically. Nested calls join the outer transaction. */
export interface TransactionManager {
  run<T>(work: () => Promise<T>): Promise<T>;
}

export interface IdGenerator {
  next(): string;
}

export interface Clock {
  now(): Date;
}
