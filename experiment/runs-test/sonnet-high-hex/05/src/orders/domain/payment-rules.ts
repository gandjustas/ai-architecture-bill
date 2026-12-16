import { Currency } from '../../shared/kernel/money';

/**
 * Business rule: an order whose total is below this amount (in minor units of its
 * currency) cannot be paid. 100 roubles, or the equivalent: 2 USD, 2 EUR.
 */
export const MINIMUM_PAYABLE_AMOUNT: Readonly<Record<Currency, number>> = {
  RUB: 10_000,
  USD: 200,
  EUR: 200,
};

export function isPayableAmount(totalMinorUnits: number, currency: Currency): boolean {
  return totalMinorUnits >= MINIMUM_PAYABLE_AMOUNT[currency];
}
