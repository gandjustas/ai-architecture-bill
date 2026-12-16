import { ValidationError } from './errors';

/** Суммы во всех контекстах хранятся целым числом копеек. */
export type Kopecks = number;

export function assertKopecks(value: unknown, field = 'amount'): asserts value is Kopecks {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError('invalid_amount', `${field} must be a non-negative integer number of kopecks`, { field });
  }
}

export function assertPositiveInt(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new ValidationError('invalid_quantity', `${field} must be a positive integer`, { field });
  }
}
