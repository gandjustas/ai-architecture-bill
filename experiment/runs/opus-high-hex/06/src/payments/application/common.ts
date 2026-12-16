import type { Principal } from '../../shared/application/Principal';
import type { EventPublisher } from '../../shared/application/ports';
import { PAYMENT_SUCCEEDED, type PaymentSucceeded } from '../contracts/events';
import {
  OrderAlreadyPaidError,
  OrderBelowMinimumAmountError,
  OrderNotPayableError,
  PayableOrderNotFoundError,
} from '../domain/errors';
import type { Payment } from '../domain/Payment';
import type { OrderGateway, PayableOrder } from './ports';

/**
 * Блокирует заказ и проверяет, что его можно оплатить от имени покупателя:
 * заказ свой, ждёт оплаты и его сумма не меньше минимальной.
 * Блокировка держится до конца транзакции: отмена, параллельная оплата
 * и подтверждение другого платежа по этому заказу ждут её завершения.
 */
export async function lockPayableOrder(
  orders: OrderGateway,
  principal: Principal,
  orderId: string,
): Promise<PayableOrder> {
  const order = await orders.lockForPayment(orderId);
  if (!order || order.customerId !== principal.userId) {
    throw new PayableOrderNotFoundError(orderId);
  }
  if (order.status === 'paid' || order.status === 'delivered') throw new OrderAlreadyPaidError(order.orderId);
  if (order.status !== 'pending_payment') throw new OrderNotPayableError(order.orderId, order.status);
  // Проверяется до обращения к провайдеру: деньги за слишком маленький заказ не списываются вовсе.
  if (!order.meetsMinimumAmount) {
    throw new OrderBelowMinimumAmountError(order.orderId, order.minimumAmountMinor, order.currency);
  }
  return order;
}

/** Сообщает контексту orders, что заказ оплачен (обработчик выполняется в той же транзакции). */
export async function publishPaymentSucceeded(events: EventPublisher, payment: Payment, now: Date): Promise<void> {
  const event: PaymentSucceeded = {
    type: PAYMENT_SUCCEEDED,
    occurredAt: now,
    paymentId: payment.id,
    orderId: payment.orderId,
    amountMinor: payment.amount.amountMinor,
    currency: payment.currency,
    method: payment.method,
  };
  await events.publish(event);
}
