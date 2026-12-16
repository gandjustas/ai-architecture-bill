import { ValidationError } from './errors';

/**
 * Регион (shared kernel): код вроде `MOW`, `SPB`, `RU-KDA`. Его понимают все контексты:
 * у пользователя — регион, в котором он работает (для персонала) или живёт (для покупателя),
 * у заказа — регион доставки. Справочника регионов в системе нет — сравниваются коды.
 */
export type Region = string & { readonly __brand: 'Region' };

const REGION_PATTERN = /^[A-Z0-9][A-Z0-9-]{0,31}$/;

/** Нормализует код региона: обрезает пробелы, приводит к верхнему регистру и проверяет формат. */
export function parseRegion(raw: unknown, field = 'region'): Region {
  const code = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!REGION_PATTERN.test(code)) {
    throw new ValidationError(
      `Поле «${field}» — код региона: латиница, цифры и дефис, до 32 символов`,
      'INVALID_REGION',
    );
  }
  return code as Region;
}

export function sameRegion(a: Region | null, b: Region | null): boolean {
  return a !== null && b !== null && a === b;
}
