import { AppError } from '../../../shared/errors.js';
import type { Currency } from '../../../shared/money.js';
import { integerInRange } from '../../../shared/values.js';
import type { ShippingAddress } from './shipping-address.js';
import type { OrderReturn } from './order-return.js';

export type OrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelling' | 'cancelled';
export type PaymentMethod = 'card' | 'paypal';
export type PromoCode = 'SALE20';

const minimumPaymentMinor: Record<Currency, number> = {
  RUB: 10_000,
  USD: 200,
  EUR: 200,
};

export interface CartItem {
  productId: string;
  quantity: number;
}

export interface OrderItem extends CartItem {
  name: string;
  unitPriceMinor: number;
  currency: Currency;
}

export interface OrderPaymentRecord {
  id: string;
  amountMinor: number;
  method: PaymentMethod;
  paymentReference: string;
  refundReference: string | null;
  refundedMinor: number;
}

export interface Order {
  id: string;
  buyerId: string;
  shippingAddress: ShippingAddress | null;
  status: OrderStatus;
  assemblyStarted: boolean;
  items: OrderItem[];
  subtotalMinor: number;
  discountMinor: number;
  totalMinor: number;
  promoCode: PromoCode | null;
  currency: Currency;
  createdAt: Date;
  payments: OrderPaymentRecord[];
  returns: OrderReturn[];
  cancellationReason: string | null;
}

export function requireCartItems(items: readonly CartItem[]): void {
  if (items.length === 0) {
    throw new AppError('CONFLICT', 'Cart is empty');
  }
}

export function parsePromoCode(input: unknown): PromoCode | null {
  const code = typeof input === 'string' ? input.trim() : input;
  if (code === undefined || code === null || code === '') {
    return null;
  }
  if (code === 'SALE20') {
    return code;
  }
  throw new AppError('INVALID_INPUT', 'Unknown promo code');
}

export function placeOrder(
  id: string,
  buyerId: string,
  items: OrderItem[],
  createdAt: Date,
  shippingAddress: ShippingAddress,
  promoCode: PromoCode | null = null,
): Order {
  requireCartItems(items);
  const currency = items[0].currency;
  let subtotalMinor = 0;
  for (const item of items) {
    if (item.currency !== currency) {
      throw new AppError('CONFLICT', 'All items in an order must use the same currency');
    }
    subtotalMinor += item.unitPriceMinor * item.quantity;
  }
  if (!Number.isSafeInteger(subtotalMinor)) {
    throw new AppError('INVALID_INPUT', 'Order total exceeds the supported range');
  }
  const volumeDiscountPercent = currency === 'RUB' && subtotalMinor > 500_000 ? 10 : 0;
  const promoDiscountPercent = promoCode === 'SALE20' ? 20 : 0;
  const discountPercent = Math.min(50, Math.max(volumeDiscountPercent, promoDiscountPercent));
  const discountMinor = Number(BigInt(subtotalMinor) * BigInt(discountPercent) / 100n);
  const totalMinor = subtotalMinor - discountMinor;

  return {
    id, buyerId, status: 'pending', items, subtotalMinor, discountMinor, totalMinor, promoCode, currency, createdAt,
    shippingAddress,
    assemblyStarted: false,
    payments: [],
    returns: [],
    cancellationReason: null,
  };
}

export function paidAmountMinor(order: Order): number {
  return order.payments.reduce((total, payment) => total + payment.amountMinor - payment.refundedMinor, 0);
}

export function capturedAmountMinor(order: Order): number {
  return order.payments.reduce((total, payment) => total + payment.amountMinor, 0);
}

export function paymentAmountMinor(order: Order, requestedMinor?: unknown): number {
  if (order.status !== 'pending') {
    throw new AppError('CONFLICT', `Order is already ${order.status}`);
  }
  const minimum = minimumPaymentMinor[order.currency];
  if (order.totalMinor < minimum) {
    throw new AppError('CONFLICT', `Minimum order total for payment is ${minimum / 100} ${order.currency}`);
  }
  const remaining = order.totalMinor - capturedAmountMinor(order);
  const amount = requestedMinor === undefined
    ? remaining
    : integerInRange(requestedMinor, Number.MAX_SAFE_INTEGER, 'amountMinor');
  if (amount > remaining || remaining <= 0) {
    throw new AppError('CONFLICT', 'Payment exceeds the remaining order balance');
  }
  if (amount === 0) {
    throw new AppError('INVALID_INPUT', 'amountMinor must be greater than zero');
  }
  return amount;
}

export function recordPayment(order: Order, payment: OrderPaymentRecord): Order {
  const amount = paymentAmountMinor(order, payment.amountMinor);
  const status = capturedAmountMinor(order) + amount === order.totalMinor ? 'paid' : 'pending';
  return { ...order, status, payments: [...order.payments, payment] };
}

function requireActiveOrder(order: Order): void {
  if (order.status !== 'pending' && order.status !== 'paid') {
    throw new AppError('CONFLICT', `Order is already ${order.status}`);
  }
}

export function markAssemblyStarted(order: Order): Order {
  requireActiveOrder(order);
  return { ...order, assemblyStarted: true };
}

export function beginCancellation(order: Order, inputReason: unknown): Order {
  requireActiveOrder(order);
  if (order.assemblyStarted) {
    throw new AppError('CONFLICT', 'Order assembly has already started');
  }
  return { ...order, status: 'cancelling', cancellationReason: parseCancellationReason(inputReason) };
}

function parseCancellationReason(input: unknown): string {
  const reason = typeof input === 'string' ? input.trim() : '';
  if (reason.length === 0 || reason.includes('\0')) {
    throw new AppError('INVALID_INPUT', 'Provide a non-empty cancellation reason');
  }
  return reason;
}

export function finishCancellation(order: Order): Order {
  if (order.status !== 'cancelling' || order.payments.some(payment => payment.refundReference === null)) {
    throw new Error('Order cancellation requires all payments to have been refunded');
  }
  return { ...order, status: 'cancelled' };
}

export function markDelivered(order: Order): Order {
  if (order.status !== 'paid') {
    throw new AppError('CONFLICT', 'Only a paid order can be marked as delivered');
  }
  return { ...order, status: 'delivered', assemblyStarted: true };
}
