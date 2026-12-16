import { validation } from './errors';

/** Region code shared by users (staff scope) and orders (delivery region), e.g. "MOSCOW". */
export type Region = string;

export const MAX_REGION_LENGTH = 64;

/** Normalizes a region name: trimmed, single spaces, upper case. */
export function parseRegion(value: unknown, field = 'region'): Region {
  const region = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').toUpperCase() : '';
  if (!region) throw validation(`${field} is required`);
  if (region.length > MAX_REGION_LENGTH) throw validation(`${field} must be at most ${MAX_REGION_LENGTH} characters`);
  return region;
}
