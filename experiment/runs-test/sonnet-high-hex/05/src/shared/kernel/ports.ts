export interface IdGenerator {
  next(): string;
}

export interface Clock {
  now(): Date;
}

/**
 * Runs the work atomically. Repositories participating in the work see the same
 * transaction implicitly (the implementation decides how), so use cases stay free
 * of persistence details.
 */
export interface TransactionManager {
  run<T>(work: () => Promise<T>): Promise<T>;
}
