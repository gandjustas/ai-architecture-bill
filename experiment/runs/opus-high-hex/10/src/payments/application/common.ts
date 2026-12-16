import type { Principal } from '../../shared/application/Principal';
import type { EventPublisher } from '../../shared/application/ports';
import { ValidationError } from '../../shared/domain/errors';
import { Money } from '../../shared/domain/Money';
import { PAYMENT_SUCCEEDED, type PaymentSucceeded } from '../contracts/events';
import {
  OrderAlreadyPaidError,
  OrderBelowMinimumAmountError,
  OrderNotPayableError,
  PayableOrderNotFoundError,
  PaymentExceedsOutstandingError,
} from '../domain/errors';
import type { Payment } from '../domain/Payment';
import type { OrderGateway, PayableOrder } from './ports';

/**
 * Блокирует заказ и проверяет, что его можно оплатить от имени покупателя:
 * заказ свой, ждёт оплаты (остаток больше нуля) и его сумма не меньше минимальной.
 * Блокировка держится до конца транзакции: отмена, параллельная оплата
 * и подтверждение другого платежа по этому заказу ждут её завершения —
 * поэтому остаток, проверенный здесь, не изменится до списания.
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
  if (order.status === 'paid' || order.status === 'delivered' || order.outstandingMinor === 0) {
    throw new OrderAlreadyPaidError(order.orderId);
  }
  if (order.status !== 'pending_payment') throw new OrderNotPayableError(order.orderId, order.status);
  // Проверяется до обращения к провайдеру: деньги за слишком маленький заказ не списываются вовсе.
  if (!order.meetsMinimumAmount) {
    throw new OrderBelowMinimumAmountError(order.orderId, order.minimumAmountMinor, order.currency);
  }
  return order;
}

/**
 * Сумма нового платежа: указанная покупателем часть или, если не указана, весь остаток.
 * Платёж должен быть больше нуля и не больше остатка — переплата запрещена.
 */
export function paymentAmountFor(order: PayableOrder, requestedMinor: number | undefined): Money {
  const amountMinor = requestedMinor ?? order.outstandingMinor;
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new ValidationError('Payment amount must be a positive integer number of minor currency units', 'INVALID_AMOUNT');
  }
  if (amountMinor > order.outstandingMinor) {
    throw new PaymentExceedsOutstandingError(order.orderId, amountMinor, order.outstandingMinor, order.currency);
  }
  return Money.of(amountMinor, order.currency);
}

/** Можно ли сейчас списать этот платёж: заказ ждёт оплаты, валюта та же, сумма не больше остатка. */
export function payableNow(order: PayableOrder | null, amount: Money): 'ok' | 'order_not_payable' | 'amount_exceeds_outstanding' {
  if (!order || order.status !== 'pending_payment' || !order.meetsMinimumAmount || order.currency !== amount.currency) {
    return 'order_not_payable';
  }
  if (amount.amountMinor > order.outstandingMinor) return 'amount_exceeds_outstanding';
  return 'ok';
}

/**
 * Сообщает контексту orders об успешном платеже (полном или частичном); orders засчитывает его
 * и, если сумма платежей сравнялась с суммой заказа, отмечает заказ оплаченным.
 * Обработчик выполняется в той же транзакции.
 */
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
