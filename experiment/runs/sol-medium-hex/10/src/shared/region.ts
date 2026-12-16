import { AppError } from './errors.js';

export function parseRegion(input: unknown): string {
  const region = typeof input === 'string'
    ? input.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase()
    : '';
  if (region.length === 0 || region.length > 120 || region.includes('\0')) {
    throw new AppError('INVALID_INPUT', 'Provide a region between 1 and 120 characters');
  }
  return region;
}
