/** Minimal transaction handle used across repositories. The infrastructure
 *  (PostgreSQL) adapts its client to this interface, so repositories never
 *  depend on the driver types. */
export interface TransactionHandle {
  query<T = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

/** Unit-of-work port. The application layer asks for a transaction and runs
 *  its use-case steps inside it. */
export interface TransactionManager {
  withTransaction<T>(fn: (tx: TransactionHandle) => Promise<T>): Promise<T>;
}
