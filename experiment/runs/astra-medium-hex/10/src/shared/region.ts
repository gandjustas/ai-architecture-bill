import { Failure } from './errors';

export function regionName(input: unknown): string {
  if (typeof input !== 'string') throw new Failure('invalid', 'Укажите регион');
  const region = input.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
  if (!region || region.length > 128 || region.includes('\0'))
    throw new Failure('invalid', 'Некорректный регион');
  return region;
}
