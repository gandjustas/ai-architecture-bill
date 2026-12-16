import { ValidationError } from './errors';

/**
 * Регион - общий язык контекстов (users: регион пользователя; orders: регион доставки заказа;
 * payments: регион заказа, по которому проведён платёж).
 *
 * Регион хранится в нормализованном виде (без лишних пробелов, в нижнем регистре), поэтому
 * «Москва», " москва " и «МОСКВА» - один и тот же регион, и сравнивать регионы можно обычным ===.
 */
export type Region = string;

export const MAX_REGION_LENGTH = 100;

export function normalizeRegion(input: string, field = 'region'): Region {
  if (typeof input !== 'string') throw new ValidationError(`${field} must be a string`);
  const normalized = input.trim().replace(/\s+/g, ' ').toLowerCase();
  if (normalized.length === 0) throw new ValidationError(`${field} must not be empty`);
  if (normalized.length > MAX_REGION_LENGTH) {
    throw new ValidationError(`${field} must be at most ${MAX_REGION_LENGTH} characters`);
  }
  return normalized;
}
