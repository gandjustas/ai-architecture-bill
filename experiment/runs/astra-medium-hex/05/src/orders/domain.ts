import { Failure } from '../shared/errors';
import { Currency, Money } from '../shared/money';

export interface Item { productId: string; quantity: number }
export interface OrderLine extends Item { name: string; priceKopecks: number; currency: Currency }
export type Status = 'pending' | 'paid' | 'cancelled' | 'delivered';
export interface Order {
  id: string; buyerId: string; status: Status; currency: Currency; createdAt: Date; items: OrderLine[];
}
export function quantity(value: unknown) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 100000)
    throw new Failure('invalid', 'Количество должно быть целым числом от 1 до 100000');
  return value;
}
export function total(items: OrderLine[]): Money {
  if (!items.length) throw new Failure('conflict', 'Корзина пуста');
  const currency = items[0].currency;
  if (items.some(item => item.currency !== currency))
    throw new Failure('conflict', 'В одном заказе все товары должны быть в одной валюте');
  const sum = items.reduce((s, i) => s + i.priceKopecks * i.quantity, 0);
  if (!Number.isSafeInteger(sum)) throw new Failure('conflict', 'Сумма заказа слишком велика');
  return { minorUnits: sum, currency };
}
const minimumPaymentMinorUnits: Record<Currency, number> = { RUB: 10_000, USD: 200, EUR: 200 };

export function payableTotal(items: OrderLine[]): Money {
  const amount = total(items);
  const minimum = minimumPaymentMinorUnits[amount.currency];
  if (amount.minorUnits < minimum)
    throw new Failure('conflict', 'Минимальная сумма для оплаты — ' + minimum / 100 + ' ' + amount.currency);
  return amount;
}

export function transition(current: Status, target: Exclude<Status, 'pending'>) {
  if (current === target) return false;
  if (current === 'pending' && (target === 'paid' || target === 'cancelled')) return true;
  if (current === 'paid' && (target === 'cancelled' || target === 'delivered')) return true;
  throw new Failure('conflict', 'Переход из ' + current + ' в ' + target + ' невозможен');
}
