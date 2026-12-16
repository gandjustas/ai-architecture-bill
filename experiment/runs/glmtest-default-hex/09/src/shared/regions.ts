import { ValidationError } from './errors';

export const REGIONS = ['msk', 'spb', 'ekb'] as const;

export type Region = (typeof REGIONS)[number];

const REGION_VALUES: readonly string[] = REGIONS;

export function isRegion(value: unknown): value is Region {
  return typeof value === 'string' && REGION_VALUES.includes(value);
}

export function validateRegion(raw: unknown): Region {
  if (!isRegion(raw)) {
    throw new ValidationError(`region must be one of: ${REGIONS.join(', ')}`);
  }
  return raw;
}
