import { ValidationError } from '../../domain/errors';

function bodyObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ValidationError('Request body must be a JSON object');
  }
  return body as Record<string, unknown>;
}

export function readObject(body: unknown, field: string): Record<string, unknown> {
  return bodyObject(bodyObject(body)[field]);
}

export function readBody(body: unknown): Record<string, unknown> {
  return bodyObject(body);
}

export function readString(source: Record<string, unknown>, field: string): string {
  const value = source[field];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError(`Field "${field}" must be a non-empty string`);
  }
  return value.trim();
}

export function readOptionalString(source: Record<string, unknown>, field: string): string | null {
  const value = source[field];
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError(`Field "${field}" must be a non-empty string`);
  }
  return value.trim();
}

export function readPositiveInt(source: Record<string, unknown>, field: string): number {
  const value = source[field];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new ValidationError(`Field "${field}" must be a positive integer`);
  }
  return value;
}

export function readNonNegativeInt(source: Record<string, unknown>, field: string): number {
  const value = source[field];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError(`Field "${field}" must be a non-negative integer`);
  }
  return value;
}
