import { HttpError } from './http';

/**
 * Normalizes a region value: trims whitespace and uppercases it.
 * Throws 400 when the value is missing or empty.
 */
export function normalizeRegion(value: unknown, field = 'region'): string {
  const region = String(value ?? '').trim().toUpperCase();
  if (!region) {
    throw new HttpError(400, `Field "${field}" is required`);
  }
  return region;
}