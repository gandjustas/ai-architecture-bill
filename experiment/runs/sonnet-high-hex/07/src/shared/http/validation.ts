import { ValidationError } from '../kernel/errors';

export type JsonObject = Record<string, unknown>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function asObject(value: unknown, what = 'body'): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ValidationError(`${what} must be a JSON object`);
  }
  return value as JsonObject;
}

export function requiredString(obj: JsonObject, field: string): string {
  const value = obj[field];
  if (typeof value !== 'string') throw new ValidationError(`${field} must be a string`);
  return value;
}

export function optionalString(obj: JsonObject, field: string): string | undefined {
  return obj[field] === undefined ? undefined : requiredString(obj, field);
}

export function requiredInt(obj: JsonObject, field: string): number {
  const value = obj[field];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new ValidationError(`${field} must be an integer`);
  }
  return value;
}

export function optionalInt(obj: JsonObject, field: string): number | undefined {
  return obj[field] === undefined ? undefined : requiredInt(obj, field);
}

export function uuidParam(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new ValidationError(`${field} must be a valid UUID`);
  }
  return value;
}
