import { Failure } from '../shared/errors';
export interface Item { productId: string; quantity: number }
export interface OrderLine extends Item { name: string; priceKopecks: number }
export type Status = 'pending' | 'paid' | 'cancelled' | 'delivered';
export interface Order {
  id: string; buyerId: string; status: Status; createdAt: Date; items: OrderLine[];
}
export function quantity(value: unknown) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 100000)
    throw new Failure('invalid', 'Количество должно быть целым числом от 1 до 100000');
  return value;
}
export function total(items: OrderLine[]) {
  if (!items.length) throw new Failure('conflict', 'Корзина пуста');
  const sum = items.reduce((s, i) => s + i.priceKopecks * i.quantity, 0);
  if (!Number.isSafeInteger(sum)) throw new Failure('conflict', 'Сумма заказа слишком велика');
  return sum;
}
export function transition(current: Status, target: Exclude<Status, 'pending'>) {
  if (current === target) return false;
  if (current === 'pending' && (target === 'paid' || target === 'cancelled')) return true;
  if (current === 'paid' && (target === 'cancelled' || target === 'delivered')) return true;
  throw new Failure('conflict', 'Переход из ' + current + ' в ' + target + ' невозможен');
}
