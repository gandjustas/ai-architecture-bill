import { validationError } from './errors';

export const MAX_REGION_LENGTH = 64;

/**
 * A region is a free-form name ("Moscow", "Saint  Petersburg"); it is compared in a normalized
 * form: trimmed, inner whitespace collapsed, lower case.
 */
export function normalizeRegion(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw validationError('invalid_region', 'region must be a string');
  }
  const region = raw.trim().replace(/\s+/g, ' ').toLowerCase();
  if (region === '' || region.length > MAX_REGION_LENGTH) {
    throw validationError('invalid_region', `region must be 1-${MAX_REGION_LENGTH} characters long`);
  }
  return region;
}

/** True only when both regions are known and equal: an unknown region matches nothing. */
export function sameRegion(a: string | null | undefined, b: string | null | undefined): boolean {
  return a !== null && a !== undefined && b !== null && b !== undefined && a === b;
}
