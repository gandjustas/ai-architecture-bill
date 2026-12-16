import { validation } from './errors';

/** Amount of money in kopecks (integer, non-negative). */
export type Kopecks = number;

export function assertKopecks(value: unknown, field = 'amount'): asserts value is Kopecks {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw validation(`${field} must be a non-negative integer amount in kopecks`);
  }
}

export function assertPositiveInt(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw validation(`${field} must be a positive integer`);
  }
}

export function assertNonNegativeInt(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw validation(`${field} must be a non-negative integer`);
  }
}
