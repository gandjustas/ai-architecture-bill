import { Currency } from '../../shared/domain/currency';
import { MoneyDto } from '../../shared/domain/money';
import { lineTotal, Order, OrderStatus } from '../domain/order';

export interface OrderLineView {
  productId: string;
  productName: string;
  unitPrice: MoneyDto;
  quantity: number;
  lineTotal: MoneyDto;
}

export interface OrderView {
  id: string;
  customerId: string;
  status: OrderStatus;
  currency: Currency;
  total: MoneyDto;
  lines: OrderLineView[];
  paymentId: string | null;
  createdAt: string;
  paidAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
}

export function toOrderView(order: Order): OrderView {
  return {
    id: order.id,
    customerId: order.customerId,
    status: order.status,
    currency: order.currency,
    total: order.total.toDto(),
    lines: order.lines.map((line) => ({
      productId: line.productId,
      productName: line.productName,
      unitPrice: line.unitPrice.toDto(),
      quantity: line.quantity,
      lineTotal: lineTotal(line).toDto(),
    })),
    paymentId: order.paymentId,
    createdAt: order.createdAt.toISOString(),
    paidAt: order.paidAt?.toISOString() ?? null,
    deliveredAt: order.deliveredAt?.toISOString() ?? null,
    cancelledAt: order.cancelledAt?.toISOString() ?? null,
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
