import type { Currency } from '../../shared/domain/money';
import type { Order, OrderStatus, OrderReturn } from '../domain/Order';
import type { DiscountKind } from '../domain/pricing';

export interface DeliveryAddressDto {
  region: string;
  city: string;
  street: string;
  postalCode: string | null;
}

export interface OrderDto {
  id: string;
  customerId: string;
  status: OrderStatus;
  /** Валюта заказа; все суммы — в её минимальных единицах. */
  currency: Currency;
  items: {
    productId: string;
    productName: string;
    unitPriceKopecks: number;
    quantity: number;
    lineTotalKopecks: number;
    /** Сколько единиц возвращено покупателем. */
    returnedQuantity: number;
  }[];
  /** Сумма позиций до скидки. */
  subtotalKopecks: number;
  /** Применённая скидка (одна, большая из доступных) или null. */
  discount: { kind: DiscountKind; percent: number; amountKopecks: number; promoCode: string | null } | null;
  /** Сумма к оплате — после скидки. */
  totalKopecks: number;
  /** Успешные платежи (части оплаты). */
  payments: { paymentId: string; amountKopecks: number; paidAt: string }[];
  /** Сумма успешных платежей. */
  paidKopecks: number;
  /** Сколько осталось заплатить (0 — оплачен или оплата больше невозможна). */
  remainingKopecks: number;
  /** Возвраты денег по платежам: при отмене (returnId = null) и при возврате позиций. */
  refunds: { refundId: string; paymentId: string; amountKopecks: number; returnId: string | null }[];
  /** Сколько всего возвращено покупателю. */
  refundedKopecks: number;
  /** Возвраты части позиций (без отмены заказа). */
  returns: OrderReturnDto[];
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
  /** Регион заказа — регион адреса доставки (null у заказов, оформленных до появления адресов). */
  region: string | null;
  deliveryAddress: DeliveryAddressDto | null;
}

export interface OrderReturnDto {
  returnId: string;
  items: { productId: string; quantity: number }[];
  /** Сумма возврата — по позициям с учётом скидки заказа. */
  amountKopecks: number;
  currency: Currency;
  reason: string;
  /** Как сумма распределилась по платежам. */
  refunds: { refundId: string; paymentId: string; amountKopecks: number }[];
  createdAt: string;
}

export function toOrderReturnDto(o: Order, r: OrderReturn): OrderReturnDto {
  return {
    returnId: r.returnId,
    items: r.items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
    amountKopecks: r.amountKopecks,
    currency: o.currency,
    reason: r.reason,
    refunds: o.refunds
      .filter((x) => x.returnId === r.returnId)
      .map((x) => ({ refundId: x.refundId, paymentId: x.paymentId, amountKopecks: x.amountKopecks })),
    createdAt: r.createdAt.toISOString(),
  };
}

export function toOrderDto(o: Order): OrderDto {
  return {
    id: o.id,
    customerId: o.customerId,
    status: o.status,
    currency: o.currency,
    items: o.lines.map((l) => ({ ...l, lineTotalKopecks: l.unitPriceKopecks * l.quantity, returnedQuantity: o.returnedQuantity(l.productId) })),
    subtotalKopecks: o.subtotalKopecks,
    discount: o.discount && { ...o.discount },
    totalKopecks: o.totalKopecks,
    payments: o.payments.map((p) => ({ paymentId: p.paymentId, amountKopecks: p.amountKopecks, paidAt: p.paidAt.toISOString() })),
    paidKopecks: o.paidKopecks,
    remainingKopecks: o.remainingKopecks,
    refunds: o.refunds.map((r) => ({ ...r })),
    refundedKopecks: o.refundedKopecks,
    returns: o.returns.map((r) => toOrderReturnDto(o, r)),
    createdAt: o.createdAt.toISOString(),
    updatedAt: o.updatedAt.toISOString(),
    paidAt: o.paidAt?.toISOString() ?? null,
    deliveredAt: o.deliveredAt?.toISOString() ?? null,
    cancelledAt: o.cancelledAt?.toISOString() ?? null,
    assemblyStarted: o.isAssemblyStarted,
    assemblyStartedAt: o.assemblyStartedAt?.toISOString() ?? null,
    cancellationReason: o.cancellationReason,
    region: o.region,
    deliveryAddress: o.deliveryAddress && { ...o.deliveryAddress },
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
