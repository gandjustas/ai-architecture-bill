import type { Currency } from '../../shared/domain/money';
import type { Order, OrderStatus } from '../domain/Order';
import type { DiscountKind } from '../domain/pricing';

export interface OrderDto {
  id: string;
  customerId: string;
  status: OrderStatus;
  /** Валюта заказа; все суммы — в её минимальных единицах. */
  currency: Currency;
  items: { productId: string; productName: string; unitPriceKopecks: number; quantity: number; lineTotalKopecks: number }[];
  /** Сумма позиций до скидки. */
  subtotalKopecks: number;
  /** Применённая скидка (одна, большая из доступных) или null. */
  discount: { kind: DiscountKind; percent: number; amountKopecks: number; promoCode: string | null } | null;
  /** Сумма к оплате — после скидки. */
  totalKopecks: number;
  paymentId: string | null;
  /** Возврат денег, если отменён оплаченный заказ. */
  refundId: string | null;
  createdAt: string;
  updatedAt: string;
  paidAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  /** Сборка начата: заказ больше нельзя отменить. */
  assemblyStarted: boolean;
  assemblyStartedAt: string | null;
  /** Причина, которую указал отменивший заказ. */
  cancellationReason: string | null;
}

export function toOrderDto(o: Order): OrderDto {
  return {
    id: o.id,
    customerId: o.customerId,
    status: o.status,
    currency: o.currency,
    items: o.lines.map((l) => ({ ...l, lineTotalKopecks: l.unitPriceKopecks * l.quantity })),
    subtotalKopecks: o.subtotalKopecks,
    discount: o.discount && { ...o.discount },
    totalKopecks: o.totalKopecks,
    paymentId: o.paymentId,
    refundId: o.refundId,
    createdAt: o.createdAt.toISOString(),
    updatedAt: o.updatedAt.toISOString(),
    paidAt: o.paidAt?.toISOString() ?? null,
    deliveredAt: o.deliveredAt?.toISOString() ?? null,
    cancelledAt: o.cancelledAt?.toISOString() ?? null,
    assemblyStarted: o.isAssemblyStarted,
    assemblyStartedAt: o.assemblyStartedAt?.toISOString() ?? null,
    cancellationReason: o.cancellationReason,
  };
}

export interface CartDto {
  items: {
    productId: string;
    productName: string | null;
    unitPriceKopecks: number | null;
    currency: Currency | null;
    quantity: number;
    lineTotalKopecks: number | null;
    available: boolean;
  }[];
  /** Валюта корзины; null — корзина пуста или в ней оказались разные валюты. */
  currency: Currency | null;
  /** null, если валюты смешаны (такую корзину нельзя оформить). */
  totalKopecks: number | null;
  mixedCurrencies: boolean;
}
