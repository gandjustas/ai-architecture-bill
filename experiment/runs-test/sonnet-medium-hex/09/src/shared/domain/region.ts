import { validation } from './errors';

/** Regions are free-form codes ("msk", "spb", ...), compared case-insensitively. */
export function parseRegion(value: unknown, field = 'region'): string {
  if (typeof value !== 'string') throw validation(`${field} is required`, 'region_required');
  const r = value.trim().toLowerCase();
  if (!r || r.length > 64 || !/^[\p{L}\p{N}_ -]+$/u.test(r)) throw validation(`${field} is invalid`, 'region_required');
  return r;
}
