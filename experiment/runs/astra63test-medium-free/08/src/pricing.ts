import { Money } from './money';

export function calculatePrice({ minor, currency }: Money, promoCode?: string) {
  const volumePercent = currency === 'RUB' && minor > 500_000 ? 10 : 0;
  const promoPercent = promoCode === 'SALE20' ? 20 : 0;
  const percent = Math.max(volumePercent, promoPercent);

  // Round once, half up. BigInt keeps the intermediate product exact.
  const rounded = (BigInt(minor) * BigInt(percent) + 50n) / 100n;
  const discountKopecks = Math.min(Number(rounded), Math.floor(minor / 2));
  return { discountKopecks, totalKopecks: minor - discountKopecks };
}
