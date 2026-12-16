import { AppError } from './errors.js';

export const MAX_QUANTITY = 2_147_483_647;

export function integerInRange(value: unknown, maximum: number, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > maximum) {
    throw new AppError('INVALID_INPUT', `${field} must be an integer between 0 and ${maximum}`);
  }
  return value;
}

export function uuid(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)) {
    throw new AppError('INVALID_INPUT', 'Expected a UUID');
  }
  return value.toLowerCase();
}
