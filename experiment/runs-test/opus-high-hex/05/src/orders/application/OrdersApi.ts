import type { Currency } from '../../shared/domain/money';
import type { Clock } from '../../shared/application/ports';
import type { Actor } from '../../shared/domain/Actor';
import type { OrderStatus } from '../domain/Order';
import { OrderNotFoundError } from '../domain/errors';
import type { OrderRepository } from '../domain/repositories';

/** Явно объявленный интерфейс контекста orders для других контекстов (оплата). */
export interface OrderPaymentInfo {
  readonly orderId: string;
  readonly customerId: string;
  readonly amountKopecks: number;
  readonly currency: Currency;
  readonly status: OrderStatus;
}

export interface OrdersApi {
  /**
   * Блокирует заказ до конца текущей транзакции и возвращает данные для оплаты.
   * null — заказа нет или он не принадлежит плательщику.
   */
  lockOrderForPayment(orderId: string, payer: Actor): Promise<OrderPaymentInfo | null>;
  markOrderPaid(orderId: string, paymentId: string): Promise<void>;
}

export class OrdersService implements OrdersApi {
  constructor(
    private readonly orders: OrderRepository,
    private readonly clock: Clock,
  ) {}

  async lockOrderForPayment(orderId: string, payer: Actor): Promise<OrderPaymentInfo | null> {
    const order = await this.orders.findByIdForUpdate(orderId);
    if (!order || !order.isOwnedBy(payer)) return null;
    return {
      orderId: order.id,
      customerId: order.customerId,
      amountKopecks: order.totalKopecks,
      currency: order.currency,
      status: order.status,
    };
  }

  async markOrderPaid(orderId: string, paymentId: string): Promise<void> {
    const order = await this.orders.findByIdForUpdate(orderId);
    if (!order) throw new OrderNotFoundError(orderId);
    order.markPaid(paymentId, this.clock.now());
    await this.orders.save(order);
  }
}
