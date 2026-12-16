import type { TransactionManager } from '../application/ports';
import type { Database } from './Database';

export class PgTransactionManager implements TransactionManager {
  constructor(private readonly db: Database) {}

  run<T>(fn: () => Promise<T>): Promise<T> {
    return this.db.transaction(fn);
  }
}
