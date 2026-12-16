import { AppError } from '../shared/errors.js';

export function bodyObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AppError('INVALID_INPUT', 'Expected a JSON object');
  }
  return value as Record<string, unknown>;
}
