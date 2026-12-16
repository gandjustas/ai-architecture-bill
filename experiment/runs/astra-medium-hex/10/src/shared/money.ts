export type Currency = 'RUB' | 'USD' | 'EUR';

export interface Money {
  minorUnits: number;
  currency: Currency;
}

export function decimalAmount(money: Money): string {
  const minor = BigInt(money.minorUnits);
  return (minor / 100n).toString() + '.' + (minor % 100n).toString().padStart(2, '0');
}
