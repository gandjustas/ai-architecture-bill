import { ValidationError } from './errors';

/**
 * Trims and validates a region string.
 * Returns null for absent/empty regions (region is optional metadata).
 */
export function normalizeRegion(value: unknown, label = 'Region'): string | null {
  if (value == null) return null;
  if (typeof value !== 'string') throw new ValidationError(`${label} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > 64) throw new ValidationError(`${label} must be at most 64 characters`);
  return trimmed;
}

/** Required variant — throws when the region is missing. */
export function requireRegion(value: unknown, label: string): string {
  const region = normalizeRegion(value, label);
  if (!region) throw new ValidationError(`${label} is required`);
  return region;
}
