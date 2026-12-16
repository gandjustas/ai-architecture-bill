import { Failure, positive, currency, normalizeRegion, type Currency } from '../shared';

export type DeliveryAddress = { region: string; address: string };

export function deliveryAddress(input: unknown): DeliveryAddress {
  if (!input || typeof input !== 'object' || !('region' in input) ||
      !('address' in input) || typeof input.address !== 'string')
    throw new Failure('invalid', 'Укажите регион и адрес доставки');
  const address = input.address.trim();
  if (!address || address.length > 500 || address.includes('\0'))
    throw new Failure('invalid', 'Укажите адрес доставки длиной до 500 символов');
  return { region: normalizeRegion(input.region), address };
}

export type Item = { productId: string; quantity: number };
export type Line = Item & { name: string; price: number; currency: Currency };
export type OrderLine = Line & { returnedQuantity: number };
export type Status = 'pending' | 'paid' | 'delivered' | 'cancelled';
export type Draft = {
  deliveryRegion: string | null; deliveryAddress: DeliveryAddress | null;
  buyerId: string; items: OrderLine[]; total: number; currency: Currency; status: Status;
  subtotal: number; discount: number; promoCode: string | null;
  paidAmount: number;
  refundedAmount: number;
  assemblyStarted: boolean; cancellationReason: string | null;
};
export type Order = Draft & { id: string; createdAt: Date };

function pricing(subtotal: number, currency: Currency, promoCode?: string) {
  const code = promoCode?.trim().toUpperCase() || null;
  if (code !== null && code !== 'SALE20')
    throw new Failure('invalid', 'Неизвестный промокод');
  const volumeRate = currency === 'RUB' && subtotal > 500_000 ? 10 : 0;
  const promoRate = code === 'SALE20' ? 20 : 0;
  const rate = Math.max(volumeRate, promoRate);
  // Round once in minor units, then enforce the absolute cap even for odd subtotals.
  const amount = BigInt(subtotal);
  const rounded = (amount * BigInt(rate) + 50n) / 100n;
  const discount = Number(rounded > amount / 2n ? amount / 2n : rounded);
  return { subtotal, promoCode: code, discount, total: subtotal - discount };
}

export function checkout(buyerId: string, items: Line[], destination: DeliveryAddress, promoCode?: string): Draft {
  if (!items.length) throw new Failure('conflict', 'Корзина пуста');
  const orderCurrency = currency(items[0].currency);
  let subtotal = 0;
  for (const line of items) {
    if (line.currency !== orderCurrency)
      throw new Failure('conflict', 'Все товары в заказе должны быть в одной валюте');
    subtotal += positive(line.price) * positive(line.quantity, 10000);
    if (!Number.isSafeInteger(subtotal)) throw new Failure('invalid', 'Слишком большая сумма заказа');
  }
  const address = deliveryAddress(destination);
  return { buyerId, items: items.map(item => ({ ...item, returnedQuantity: 0 })),
    refundedAmount: 0, deliveryAddress: address, deliveryRegion: address.region,
    ...pricing(subtotal, orderCurrency, promoCode), currency: orderCurrency, status: 'pending',
    assemblyStarted: false, cancellationReason: null, paidAmount: 0 };
}

export function startAssembly(order: Order): Order {
  if (order.assemblyStarted || (order.status !== 'pending' && order.status !== 'paid'))
    throw new Failure('conflict', 'Нельзя начать сборку этого заказа');
  return { ...order, assemblyStarted: true };
}

export function cancelOrder(order: Order, reason: string): Order & { cancellationReason: string } {
  if (order.assemblyStarted)
    throw new Failure('conflict', 'Сборка уже началась, отмена невозможна');
  if (order.status !== 'pending' && order.status !== 'paid')
    throw new Failure('conflict', 'Заказ уже доставлен или отменён');
  const detail = reason.trim();
  if (!detail || detail.length > 500)
    throw new Failure('invalid', 'Укажите причину отмены от 1 до 500 символов');
  return { ...order, status: 'cancelled', cancellationReason: detail, refundedAmount: order.paidAmount };
}

const minimumPayment: Readonly<Record<Currency, number>> = {
  RUB: 10000,
  USD: 200,
  EUR: 200
};

export function applyPayment(order: Order, requested?: number): Order {
  if (order.status !== 'pending') throw new Failure('conflict', 'Заказ не ожидает оплаты');
  if (order.total < minimumPayment[order.currency])
    throw new Failure('conflict', 'Минимальная сумма оплаты — ' + minimumPayment[order.currency] / 100 + ' ' + order.currency);
  const remaining = order.total - order.paidAmount;
  const amount = requested === undefined ? remaining : positive(requested, Number.MAX_SAFE_INTEGER);
  if (amount > remaining) throw new Failure('conflict', 'Платёж превышает остаток по заказу');
  const paidAmount = order.paidAmount + amount;
  return { ...order, paidAmount, status: paidAmount === order.total ? 'paid' : 'pending' };
}

export function deliverOrder(order: Order): Order {
  if (order.status !== 'paid') throw new Failure('conflict', 'Доставить можно только оплаченный заказ');
  return { ...order, status: 'delivered' };
}
