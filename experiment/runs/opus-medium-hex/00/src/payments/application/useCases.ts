import { Actor, isAdmin } from '../../shared/domain/actor';
import { ConflictError, NotFoundError } from '../../shared/domain/errors';
import { EventPublisher } from '../../shared/application/events';
import { Clock, IdGenerator, TransactionRunner } from '../../shared/application/ports';
import { CardDetails, CardInput } from '../domain/card';
import { Payment, PaymentDeclinedError, PaymentStatus } from '../domain/payment';
import { PAYMENT_DECLINED, PAYMENT_SUCCEEDED, PaymentDeclinedEvent, PaymentSucceededEvent } from '../contracts';
import { OrdersGateway, PaymentGateway, PaymentRepository } from './ports';

export interface PaymentView {
  id: string;
  orderId: string;
  amountKopecks: number;
  status: PaymentStatus;
  cardLast4: string;
  failureReason: string | null;
  createdAt: string;
}

function toPaymentView(payment: Payment): PaymentView {
  return {
    id: payment.id,
    orderId: payment.orderId,
    amountKopecks: payment.amount.kopecks,
    status: payment.status,
    cardLast4: payment.cardLast4,
    failureReason: payment.failureReason,
    createdAt: payment.createdAt.toISOString(),
  };
}

/**
 * Оплата заказа картой. Заказ блокируется на время платежа, поэтому
 * одновременная отмена или повторная оплата невозможны.
 */
export class PayForOrder {
  constructor(
    private readonly orders: OrdersGateway,
    private readonly gateway: PaymentGateway,
    private readonly payments: PaymentRepository,
    private readonly events: EventPublisher,
    private readonly tx: TransactionRunner,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(actor: Actor, orderId: string, cardInput: CardInput): Promise<PaymentView> {
    const card = CardDetails.create(cardInput, this.clock.now());

    const payment = await this.tx.run(async () => {
      const order = await this.orders.findOrderToPay(orderId);
      if (!order || order.customerId !== actor.userId) {
        throw new NotFoundError('Заказ не найден', 'ORDER_NOT_FOUND');
      }
      if (!order.awaitingPayment) {
        throw new ConflictError('Заказ не ожидает оплаты', 'ORDER_NOT_PAYABLE');
      }

      const paymentId = this.ids.next();
      const result = await this.gateway.charge({
        amount: order.amount,
        card,
        idempotencyKey: paymentId,
        description: `Оплата заказа ${order.orderId}`,
      });
      const now = this.clock.now();
      const base = { id: paymentId, orderId: order.orderId, customerId: order.customerId, amount: order.amount, cardLast4: card.last4, now };
      const payment = result.approved
        ? Payment.succeeded({ ...base, providerTransactionId: result.transactionId })
        : Payment.declined({ ...base, reason: result.reason });
      await this.payments.save(payment);

      if (payment.isSuccessful) {
        const event: PaymentSucceededEvent = {
          type: PAYMENT_SUCCEEDED,
          occurredAt: now,
          payload: { paymentId: payment.id, orderId: payment.orderId, customerId: payment.customerId, amountKopecks: payment.amount.kopecks },
        };
        await this.events.publish(event); // orders переведёт заказ в PAID в этой же транзакции
      } else {
        const event: PaymentDeclinedEvent = {
          type: PAYMENT_DECLINED,
          occurredAt: now,
          payload: {
            paymentId: payment.id,
            orderId: payment.orderId,
            customerId: payment.customerId,
            amountKopecks: payment.amount.kopecks,
            reason: payment.failureReason ?? '',
          },
        };
        await this.events.publish(event);
      }
      return payment;
    });

    // Отклонённый платёж фиксируется в истории, а клиенту возвращается ошибка.
    if (!payment.isSuccessful) {
      throw new PaymentDeclinedError(payment.failureReason ?? 'причина не указана');
    }
    return toPaymentView(payment);
  }
}

export class ListOrderPayments {
  constructor(
    private readonly orders: OrdersGateway,
    private readonly payments: PaymentRepository,
    private readonly tx: TransactionRunner,
  ) {}

  async execute(actor: Actor, orderId: string): Promise<PaymentView[]> {
    return this.tx.run(async () => {
      const order = await this.orders.findOrderToPay(orderId);
      if (!order || (!isAdmin(actor) && order.customerId !== actor.userId)) {
        throw new NotFoundError('Заказ не найден', 'ORDER_NOT_FOUND');
      }
      return (await this.payments.listByOrder(orderId)).map(toPaymentView);
    });
  }
}
