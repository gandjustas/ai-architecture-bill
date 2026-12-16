import { AppError } from './errors';

export function normalizeRegion(value: string): string {
  const region = value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
  if (!region || region.includes('\0')) throw new AppError('INVALID_INPUT', 'Region must not be blank');
  return region;
}
