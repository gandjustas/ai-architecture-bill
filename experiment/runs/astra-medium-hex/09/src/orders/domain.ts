import { Failure } from '../shared/errors';
import { Currency, Money } from '../shared/money';
import { regionName } from '../shared/region';

export interface DeliveryAddress { region: string; line: string }
export function deliveryAddress(input: unknown): DeliveryAddress {
  if (!input || typeof input !== 'object' || !('region' in input) || !('line' in input) ||
      typeof input.line !== 'string' || !input.line.trim() || input.line.includes('\0'))
    throw new Failure('invalid', 'Укажите регион и строку адреса доставки');
  return { region: regionName(input.region), line: input.line.trim() };
}

export interface Item { productId: string; quantity: number }
export interface OrderLine extends Item { name: string; priceKopecks: number; currency: Currency }
export type Status = 'pending' | 'paid' | 'cancelled' | 'delivered';
export interface OrderDiscount {
  promoCode: string | null;
  discountPercent: number;
}
export interface Order extends OrderDiscount {
  deliveryAddress: DeliveryAddress | null;
  deliveryRegion: string | null;
  assemblyStarted: boolean;
  id: string; buyerId: string; status: Status; currency: Currency; createdAt: Date; items: OrderLine[];
}
export function quantity(value: unknown) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 100000)
    throw new Failure('invalid', 'Количество должно быть целым числом от 1 до 100000');
  return value;
}
export function subtotal(items: OrderLine[]): Money {
  if (!items.length) throw new Failure('conflict', 'Корзина пуста');
  const currency = items[0].currency;
  if (items.some(item => item.currency !== currency))
    throw new Failure('conflict', 'В одном заказе все товары должны быть в одной валюте');
  const sum = items.reduce((s, i) => s + i.priceKopecks * i.quantity, 0);
  if (!Number.isSafeInteger(sum)) throw new Failure('conflict', 'Сумма заказа слишком велика');
  return { minorUnits: sum, currency };
}
const minimumPaymentMinorUnits: Record<Currency, number> = { RUB: 10_000, USD: 200, EUR: 200 };

export function checkoutDiscount(gross: Money, code: unknown): OrderDiscount {
  if (code !== undefined && code !== 'SALE20')
    throw new Failure('invalid', 'Неизвестный промокод');
  const volumePercent = gross.currency === 'RUB' && gross.minorUnits > 500_000 ? 10 : 0;
  const promoPercent = code === 'SALE20' ? 20 : 0;
  return {
    promoCode: code === 'SALE20' ? code : null,
    discountPercent: Math.min(50, Math.max(volumePercent, promoPercent))
  };
}

export function orderAmounts(order: Order) {
  const subtotalKopecks = subtotal(order.items).minorUnits;
  const discountKopecks = Number(BigInt(subtotalKopecks) * BigInt(order.discountPercent) / 100n);
  return { subtotalKopecks, discountKopecks, totalKopecks: subtotalKopecks - discountKopecks };
}

export function payableTotal(order: Order): Money {
  const amount = { minorUnits: orderAmounts(order).totalKopecks, currency: order.currency };
  const minimum = minimumPaymentMinorUnits[amount.currency];
  if (amount.minorUnits < minimum)
    throw new Failure('conflict', 'Минимальная сумма для оплаты — ' + minimum / 100 + ' ' + amount.currency);
  return amount;
}

export function cancellationReason(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0'))
    throw new Failure('invalid', 'Укажите причину отмены');
  return value.trim();
}

export function canStartAssembly(order: Order): boolean {
  if (order.status !== 'pending' && order.status !== 'paid')
    throw new Failure('conflict', 'Сборку можно начать только для активного заказа');
  return !order.assemblyStarted;
}

export function transition(order: Order, target: Exclude<Status, 'pending'>) {
  const current = order.status;
  if (target === 'cancelled' && order.assemblyStarted)
    throw new Failure('conflict', 'После начала сборки отменить заказ нельзя');
  if (current === target) return false;
  if (current === 'pending' && (target === 'paid' || target === 'cancelled')) return true;
  if (current === 'paid' && (target === 'cancelled' || target === 'delivered')) return true;
  throw new Failure('conflict', 'Переход из ' + current + ' в ' + target + ' невозможен');
}
