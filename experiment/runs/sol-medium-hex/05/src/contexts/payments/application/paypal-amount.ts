import type { Money } from '../../../shared/money.js';
import type { PayPalAmount } from './ports.js';

export function toPayPalAmount({ amountMinor, currency }: Money): PayPalAmount {
  const minor = BigInt(amountMinor);
  const whole = minor / 100n;
  const fraction = (minor % 100n).toString().padStart(2, '0');
  return { currencyCode: currency, value: `${whole}.${fraction}` };
}
