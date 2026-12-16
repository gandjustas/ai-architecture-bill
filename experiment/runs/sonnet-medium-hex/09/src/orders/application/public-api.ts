import { Currency } from '../../shared/domain/currency';
import { NotFoundError } from '../../shared/domain/errors';
import { OrderRepository } from './ports/ports';

/** Публичный интерфейс контекста orders (для payments). */
export interface OrderForPayment {
  orderId: string;
  userId: string;
  amountKopecks: number;
  currency: Currency;
  /** Регион доставки заказа (для региональных прав на платежи). */
  region: string;
  payable: boolean;
}
export interface OrdersApi {
  getOrderForPayment(orderId: string): Promise<OrderForPayment>;
}

export class OrdersFacade implements OrdersApi {
  constructor(private readonly orders: OrderRepository) {}
  async getOrderForPayment(orderId: string): Promise<OrderForPayment> {
    const o = await this.orders.findById(orderId);
    if (!o) throw new NotFoundError('Заказ не найден');
    return { orderId: o.id, userId: o.userId, amountKopecks: o.totalKopecks, currency: o.currency, region: o.deliveryRegion, payable: o.status === 'pending_payment' };
  }
}

/** Контракт события, на которое подписан orders (публикует контекст payments). */
export const PAYMENT_SUCCEEDED = 'payments.payment-succeeded';
export interface PaymentSucceededEvent {
  type: typeof PAYMENT_SUCCEEDED;
  occurredAt: Date;
  orderId: string;
  paymentId: string;
}

/** Контракт события, на которое подписан orders (публикует payments). */
export const PAYMENT_REFUNDED = 'payments.payment-refunded';
export interface PaymentRefundedEvent {
  type: typeof PAYMENT_REFUNDED;
  occurredAt: Date;
  orderId: string;
  amountKopecks: number;
  currency: Currency;
  reason: string;
}
