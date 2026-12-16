import { HttpError } from './errors';

/**
 * Регионы присутствия сервиса. У каждого пользователя (и, значит, у каждого
 * сотрудника) есть регион; у заказа — регион доставки. Менеджер и админ
 * работают только с заказами своего региона.
 */
export const REGIONS = ['moscow', 'spb', 'regions'] as const;

export type Region = (typeof REGIONS)[number];

export function isRegion(value: unknown): value is Region {
  return typeof value === 'string' && (REGIONS as readonly string[]).includes(value);
}

export function parseRegion(value: unknown, field = 'region'): Region {
  if (!isRegion(value)) {
    throw new HttpError(
      400,
      `Поле "${field}" должно быть одним из регионов: ${REGIONS.join(', ')}`,
    );
  }
  return value;
}
