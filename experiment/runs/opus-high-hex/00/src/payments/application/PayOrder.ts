import type { Principal } from '../../shared/application/Principal';
import type { Clock, EventPublisher, IdGenerator, TransactionManager } from '../../shared/application/ports';
import { Money } from '../../shared/domain/Money';
import { PAYMENT_SUCCEEDED, type PaymentSucceeded } from '../contracts/events';
import { CardDetails, type CardInput } from '../domain/CardDetails';
import { OrderAlreadyPaidError, OrderNotPayableError, PayableOrderNotFoundError } from '../domain/errors';
import { Payment } from '../domain/Payment';
import type { PaymentRepository } from '../domain/PaymentRepository';
import type { OrderGateway, PaymentGateway } from './ports';

export interface PaymentDto {
  readonly id: string;
  readonly orderId: string;
  readonly amountKopecks: number;
  readonly status: 'succeeded' | 'declined';
  readonly cardBrand: string;
  readonly cardLast4: string;
  readonly declineReason: string | null;
  readonly createdAt: string;
}

function toPaymentDto(payment: Payment): PaymentDto {
  const s = payment.toSnapshot();
  return {
    id: s.id,
    orderId: s.orderId,
    amountKopecks: s.amountKopecks,
    status: s.status,
    cardBrand: s.cardBrand,
    cardLast4: s.cardLast4,
    declineReason: s.declineReason,
    createdAt: s.createdAt.toISOString(),
  };
}

/**
 * Оплата заказа картой его владельцем.
 *
 * Заказ блокируется на всё время платежа, поэтому параллельные оплата/отмена
 * или двойная оплата невозможны. Успешный платёж публикует PaymentSucceeded;
 * контекст orders в той же транзакции переводит заказ в «оплачен».
 * Отклонённый платёж сохраняется для истории, заказ остаётся ожидающим оплаты.
 *
 * Компромисс: вызов шлюза идёт внутри транзакции. Для заглушки это приемлемо;
 * с реальным эквайрингом используется ключ идемпотентности и сверка (reconciliation)
 * на случай, если списание прошло, а транзакция БД откатилась.
 */
export class PayOrder {
  constructor(
    private readonly orders: OrderGateway,
    private readonly payments: PaymentRepository,
    private readonly gateway: PaymentGateway,
    private readonly events: EventPublisher,
    private readonly tx: TransactionManager,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(principal: Principal, input: { orderId: string; card: CardInput }): Promise<PaymentDto> {
    const card = CardDetails.create(input.card, this.clock.now());

    return this.tx.runInTransaction(async () => {
      const order = await this.orders.lockForPayment(input.orderId);
      if (!order || order.customerId !== principal.userId) {
        throw new PayableOrderNotFoundError(input.orderId);
      }
      if (order.status === 'paid') throw new OrderAlreadyPaidError(order.orderId);
      if (order.status !== 'pending_payment') throw new OrderNotPayableError(order.orderId, order.status);

      const paymentId = this.ids.newId();
      const amount = Money.ofKopecks(order.amountKopecks);
      const result = await this.gateway.charge({
        idempotencyKey: paymentId,
        amountKopecks: amount.kopecks,
        currency: 'RUB',
        card,
        description: `Order ${order.orderId}`,
      });
      const now = this.clock.now();

      if (result.status === 'declined') {
        const declined = Payment.declined({ id: paymentId, orderId: order.orderId, amount, card, reason: result.reason, now });
        await this.payments.add(declined);
        return toPaymentDto(declined);
      }

      const payment = Payment.succeeded({
        id: paymentId,
        orderId: order.orderId,
        amount,
        card,
        providerTransactionId: result.transactionId,
        now,
      });
      await this.payments.add(payment);

      const event: PaymentSucceeded = {
        type: PAYMENT_SUCCEEDED,
        occurredAt: now,
        paymentId: payment.id,
        orderId: payment.orderId,
        amountKopecks: amount.kopecks,
      };
      await this.events.publish(event);
      return toPaymentDto(payment);
    });
  }
}
