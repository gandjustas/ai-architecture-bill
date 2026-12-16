import { Currency } from '../../shared/domain/currency';
import { MoneyDto } from '../../shared/domain/money';
import { lineTotal, Order, OrderStatus } from '../domain/order';
import { DiscountKind } from '../domain/discountPolicy';

export interface OrderLineView {
  productId: string;
  productName: string;
  unitPrice: MoneyDto;
  quantity: number;
  lineTotal: MoneyDto;
  /** Сколько единиц уже возвращено частичными возвратами. */
  returnedQuantity: number;
}

export interface OrderReturnView {
  id: string;
  items: { productId: string; quantity: number }[];
  /** Сумма возврата — по позициям с учётом скидки заказа. */
  amount: MoneyDto;
  /** Как сумма распределена по платежам. */
  refunds: { paymentId: string; amount: MoneyDto }[];
  reason: string;
  initiatedBy: string;
  createdAt: string;
}

export interface DiscountView {
  kind: DiscountKind;
  percent: number;
  amount: MoneyDto;
  promoCode: string | null;
}

export interface OrderView {
  id: string;
  customerId: string;
  status: OrderStatus;
  currency: Currency;
  deliveryAddress: { region: string; city: string; street: string; postalCode: string | null };
  /** Регион доставки (из адреса) — определяет, какие сотрудники видят заказ. */
  deliveryRegion: string;
  /** Сумма «цена × количество» до скидки. */
  subtotal: MoneyDto;
  discount: DiscountView | null;
  /** Сумма к оплате — после скидки. */
  total: MoneyDto;
  lines: OrderLineView[];
  /** Засчитанные успешные платежи (оплата может быть частями). */
  payments: { paymentId: string; amount: MoneyDto; receivedAt: string }[];
  paidAmount: MoneyDto;
  /** Остаток к оплате; 0 — оплачен полностью. */
  outstanding: MoneyDto;
  /** Частичные возвраты позиций (без отмены заказа). */
  returns: OrderReturnView[];
  /** Сколько денег уже возвращено частичными возвратами. */
  refundedAmount: MoneyDto;
  createdAt: string;
  paidAt: string | null;
  assemblyStarted: boolean;
  assemblyStartedAt: string | null;
  /** Можно ли ещё отменить заказ (без учёта прав конкретного пользователя). */
  cancellable: boolean;
  deliveredAt: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
}

export function toOrderView(order: Order): OrderView {
  return {
    id: order.id,
    customerId: order.customerId,
    status: order.status,
    currency: order.currency,
    deliveryAddress: { ...order.deliveryAddress },
    deliveryRegion: order.deliveryRegion,
    subtotal: order.subtotal.toDto(),
    discount: order.discount
      ? {
          kind: order.discount.kind,
          percent: order.discount.percent,
          amount: order.discount.amount.toDto(),
          promoCode: order.discount.promoCode,
        }
      : null,
    total: order.total.toDto(),
    lines: order.lines.map((line) => ({
      productId: line.productId,
      productName: line.productName,
      unitPrice: line.unitPrice.toDto(),
      quantity: line.quantity,
      lineTotal: lineTotal(line).toDto(),
      returnedQuantity: order.returnedQuantity(line.productId),
    })),
    payments: order.payments.map((p) => ({
      paymentId: p.paymentId,
      amount: p.amount.toDto(),
      receivedAt: p.receivedAt.toISOString(),
    })),
    paidAmount: order.paidAmount.toDto(),
    outstanding: order.outstanding.toDto(),
    returns: order.returns.map((r) => ({
      id: r.id,
      items: r.items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
      amount: r.amount.toDto(),
      refunds: r.refunds.map((p) => ({ paymentId: p.paymentId, amount: p.amount.toDto() })),
      reason: r.reason,
      initiatedBy: r.initiatedBy,
      createdAt: r.createdAt.toISOString(),
    })),
    refundedAmount: order.refundedAmount.toDto(),
    createdAt: order.createdAt.toISOString(),
    paidAt: order.paidAt?.toISOString() ?? null,
    assemblyStarted: order.isAssemblyStarted,
    assemblyStartedAt: order.assemblyStartedAt?.toISOString() ?? null,
    cancellable: (order.status === 'PENDING_PAYMENT' || order.status === 'PAID') && !order.isAssemblyStarted,
    deliveredAt: order.deliveredAt?.toISOString() ?? null,
    cancelledAt: order.cancelledAt?.toISOString() ?? null,
    cancellationReason: order.cancellationReason,
  };
}

export interface CartLineView {
  productId: string;
  name: string | null;
  unitPrice: MoneyDto | null;
  quantity: number;
  lineTotal: MoneyDto | null;
  available: boolean;
}

export interface CartView {
  items: CartLineView[];
  /** Валюта корзины; null — корзина пуста. */
  currency: Currency | null;
  /**
   * Итог по доступным позициям. null, если валюты в корзине разошлись
   * (администратор сменил валюту товара) — тогда оформить заказ нельзя.
   */
  total: MoneyDto | null;
  mixedCurrencies: boolean;
}
