import { ValidationError } from './errors';

/**
 * Общее ядро: регион — код субъекта по ISO 3166-2 (страна-субъект), например RU-MOW (Москва),
 * RU-SPE (Санкт-Петербург), DE-BE (Берлин). Регион есть у пользователя (зона ответственности персонала)
 * и у заказа (регион доставки). Права по регионам решают сами контексты.
 */
export type Region = string & { readonly __region: unique symbol };

const REGION_RE = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;

export function isRegion(value: unknown): value is Region {
  return typeof value === 'string' && REGION_RE.test(value);
}

/** Нормализует (регистр, пробелы) и проверяет код региона. */
export function parseRegion(value: unknown, field = 'region'): Region {
  const normalized = typeof value === 'string' ? value.trim().toUpperCase() : value;
  if (!isRegion(normalized)) {
    throw new ValidationError('invalid_region', `${field} must be an ISO 3166-2 region code like "RU-MOW"`, { field });
  }
  return normalized;
}

/** Совпадают ли регионы; отсутствующий регион не совпадает ни с чем. */
export function sameRegion(a: Region | null | undefined, b: Region | null | undefined): boolean {
  return a != null && b != null && a === b;
}
