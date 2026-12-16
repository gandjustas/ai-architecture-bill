import { ValidationError } from './errors';

/** Денежные суммы везде хранятся целым числом копеек. */
export function assertKopecks(value: number, field = 'amount'): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError(`${field} must be a non-negative integer number of kopecks`);
  }
}

export function assertPositiveInt(value: number, field = 'value'): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
}

export function assertNonNegativeInt(value: number, field = 'value'): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError(`${field} must be a non-negative integer`);
  }
}

export function assertNonBlank(value: string, field: string, maxLength: number): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new ValidationError(`${field} must not be empty`);
  if (trimmed.length > maxLength) throw new ValidationError(`${field} must be at most ${maxLength} characters`);
  return trimmed;
}
