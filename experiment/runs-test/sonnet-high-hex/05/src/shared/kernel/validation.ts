import { validationError } from './errors';

export function requireInteger(
  value: unknown,
  field: string,
  opts: { min?: number; max?: number } = {},
): number {
  const { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = opts;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw validationError('invalid_' + field, `${field} must be an integer`);
  }
  if (value < min || value > max) {
    throw validationError('invalid_' + field, `${field} must be between ${min} and ${max}`);
  }
  return value;
}

export function requireText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw validationError('invalid_' + field, `${field} must be a non-empty string`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw validationError('invalid_' + field, `${field} must be at most ${maxLength} characters`);
  }
  return trimmed;
}
