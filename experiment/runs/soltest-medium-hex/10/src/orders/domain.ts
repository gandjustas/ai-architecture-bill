import type { Currency } from '../shared/currency';
import { AppError } from '../shared/errors';
import { normalizeRegion } from '../shared/region';

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';
export type PromoCode = 'SALE20';
export type CartItem = { productId: string; quantity: number };
export type OrderItem = CartItem & { name: string; unitPriceMinorUnits: number; returnedQuantity: number };
export type DeliveryAddress = { region: string; addressLine: string };
export type Order = {
  id: string;
  customerId: string;
  status: OrderStatus;
  assemblyStarted: boolean;
  deliveryAddress: DeliveryAddress | null;
  items: OrderItem[];
  subtotalMinorUnits: number;
  discountMinorUnits: number;
  totalMinorUnits: number;
  paidMinorUnits: number;
  returnedMinorUnits: number;
  promoCode: PromoCode | null;
  currency: Currency;
  createdAt: Date;
};

export function validateDeliveryAddress({ region, addressLine }: DeliveryAddress): DeliveryAddress {
  addressLine = addressLine.trim();
  if (!addressLine || addressLine.includes('\0')) throw new AppError('INVALID_INPUT', 'Delivery address must not be blank');
  return { region: normalizeRegion(region), addressLine };
}

export function validateQuantity(quantity: number): void {
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 2_147_483_647) {
    throw new AppError('INVALID_INPUT', 'Quantity must be a non-negative integer up to 2147483647');
  }
}

export function parsePromoCode(value?: string): PromoCode | null {
  if (value === undefined) return null;
  const promoCode = value.trim();
  if (promoCode === 'SALE20') return promoCode;
  throw new AppError('INVALID_INPUT', 'Unknown promo code');
}

export function calculateOrderPricing(items: OrderItem[], currency: Currency, promoCode: PromoCode | null) {
  const subtotalMinorUnits = items.reduce((sum, item) => sum + item.unitPriceMinorUnits * item.quantity, 0);
  if (!Number.isSafeInteger(subtotalMinorUnits)) {
    throw new AppError('INVALID_INPUT', 'Order total exceeds the supported amount');
  }

  const orderDiscountPercent = currency === 'RUB' && subtotalMinorUnits > 500_000 ? 10 : 0;
  const promoDiscountPercent = promoCode === 'SALE20' ? 20 : 0;
  const discountPercent = Math.min(50, Math.max(orderDiscountPercent, promoDiscountPercent));
  const discountMinorUnits = Number(BigInt(subtotalMinorUnits) * BigInt(discountPercent) / 100n);
  return { subtotalMinorUnits, discountMinorUnits, totalMinorUnits: subtotalMinorUnits - discountMinorUnits };
}

const allowedTransitions: Record<OrderStatus, readonly OrderStatus[]> = {
  pending_payment: ['cancelled'],
  paid: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
};

const minimumPaymentMinorUnits: Record<Currency, number> = {
  RUB: 10_000,
  USD: 200,
  EUR: 200,
};

export function changeStatus(order: Order, status: 'cancelled' | 'delivered'): Order {
  if (!allowedTransitions[order.status].includes(status)) {
    throw new AppError('ORDER_STATE', `Cannot change order status from ${order.status} to ${status}`);
  }
  if (status === 'cancelled' && order.assemblyStarted) {
    throw new AppError('ORDER_STATE', 'Cannot cancel an order once assembly has started');
  }
  return { ...order, status, paidMinorUnits: status === 'cancelled' ? 0 : order.paidMinorUnits };
}

export function applyPayment(order: Order, requestedAmount?: number): { order: Order; amountMinorUnits: number } {
  if (order.status !== 'pending_payment') {
    throw new AppError('ORDER_STATE', `Cannot pay for an order in status ${order.status}`);
  }
  const minimum = minimumPaymentMinorUnits[order.currency];
  if (order.totalMinorUnits < minimum) {
    throw new AppError('ORDER_BELOW_PAYMENT_MINIMUM', `Minimum order total for payment is ${minimum / 100} ${order.currency}`);
  }
  const remaining = order.totalMinorUnits - order.returnedMinorUnits - order.paidMinorUnits;
  const amountMinorUnits = requestedAmount ?? remaining;
  if (!Number.isSafeInteger(amountMinorUnits) || amountMinorUnits <= 0) {
    throw new AppError('INVALID_INPUT', 'amountMinorUnits must be a positive safe integer');
  }
  if (amountMinorUnits > remaining) {
    throw new AppError('PAYMENT_EXCEEDS_BALANCE', 'Payment amount exceeds the remaining order balance');
  }
  return {
    amountMinorUnits,
    order: {
      ...order,
      paidMinorUnits: order.paidMinorUnits + amountMinorUnits,
      status: amountMinorUnits === remaining ? 'paid' : 'pending_payment',
    },
  };
}

export function startAssembly(order: Order): Order {
  if (order.status !== 'pending_payment' && order.status !== 'paid') {
    throw new AppError('ORDER_STATE', `Cannot start assembly for an order in status ${order.status}`);
  }
  return { ...order, assemblyStarted: true };
}
