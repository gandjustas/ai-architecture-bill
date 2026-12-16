import { ValidationError } from './errors';

/**
 * Регион — код вида ISO 3166-2 (например, RU-MOW, RU-SPE): страна и, через дефис, субъект.
 * Регион есть у пользователя (сотрудник работает с заказами и платежами только своего региона)
 * и у заказа (регион доставки из адреса). Регистр и пробелы по краям не важны: « ru-mow » — это RU-MOW.
 */
export type Region = string;

const REGION_RE = /^[A-Z]{2}(-[A-Z0-9]{1,10})?$/;

export function parseRegion(raw: string, field = 'region'): Region {
  const value = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!REGION_RE.test(value)) {
    throw new ValidationError(`${field} must be a region code like RU-MOW (ISO 3166-2)`, 'INVALID_REGION');
  }
  return value;
}

export function isRegion(value: string): value is Region {
  return REGION_RE.test(value);
}
