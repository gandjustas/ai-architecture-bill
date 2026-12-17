import { DomainError } from './errors';

/**
 * Shared kernel: поддерживаемые валюты.
 * Все цены и суммы во всём сервисе хранятся в копейках/центах выбранной валюты
 * (целые числа); валюта заказа/платежа фиксируется явно.
 */
export type Currency = 'RUB' | 'USD' | 'EUR';

export const SUPPORTED_CURRENCIES: readonly Currency[] = ['RUB', 'USD', 'EUR'];

export function isCurrency(value: unknown): value is Currency {
  return SUPPORTED_CURRENCIES.includes(value as Currency);
}

export function assertCurrency(value: unknown): Currency {
  if (!isCurrency(value)) {
    throw new DomainError(
      `Неподдерживаемая валюта. Допустимые: ${SUPPORTED_CURRENCIES.join(', ')}`
    );
  }
  return value;
}
