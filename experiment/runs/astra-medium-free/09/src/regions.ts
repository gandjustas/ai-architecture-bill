import { HttpError } from './errors';

export function regionName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
    throw new HttpError(400, 'Укажите регион');
  }
  return value.trim().normalize('NFC').replace(/\s+/g, ' ').toLowerCase();
}

export function deliveryAddress(value: unknown) {
  if (!value || typeof value !== 'object' || !('line' in value) ||
      typeof value.line !== 'string' || !value.line.trim() || value.line.includes('\0') || !('region' in value)) {
    throw new HttpError(400, 'Укажите регион и строку адреса доставки');
  }
  return { region: regionName(value.region), line: value.line.trim() };
}
