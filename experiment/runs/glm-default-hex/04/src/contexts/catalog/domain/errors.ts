import { ConflictError } from '../../../shared/domain/errors';

export class InsufficientStockError extends ConflictError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, details);
  }
}
