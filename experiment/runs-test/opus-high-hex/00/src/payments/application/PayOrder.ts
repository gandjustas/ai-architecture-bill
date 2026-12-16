import type { Clock, IdGenerator, TransactionManager } from '../../shared/application/ports';
import type { Actor } from '../../shared/domain/Actor';
import { Card, type CardInput } from '../domain/Card';
import { assertOrderPayable, Payment } from '../domain/Payment';
import { PaymentDeclinedError, PaymentOrderNotFoundError } from '../domain/errors';
import type { PaymentRepository } from '../domain/PaymentRepository';
import type { OrdersPort, PaymentGateway } from './ports';

export interface PaymentDto {
  id: string;
  orderId: string;
  amountKopecks: number;
  status: 'succeeded' | 'declined';
  cardLast4: string;
  cardBrand: string;
  gatewayTransactionId: string | null;
  failureReason: string | null;
  createdAt: string;
}

export function toPaymentDto(p: Payment): PaymentDto {
  return {
    id: p.id,
    orderId: p.orderId,
    amountKopecks: p.amountKopecks,
    status: p.status,
    cardLast4: p.cardLast4,
    cardBrand: p.cardBrand,
    gatewayTransactionId: p.gatewayTransactionId,
    failureReason: p.failureReason,
    createdAt: p.createdAt.toISOString(),
  };
}

/**
 * Оплата заказа картой. Заказ блокируется на время платежа, поэтому
 * параллельные оплата/отмена/повторная оплата одного заказа сериализуются.
 */
export class PayOrder {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly orders: OrdersPort,
    private readonly gateway: PaymentGateway,
    private readonly tx: TransactionManager,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(actor: Actor, orderId: string, cardInput: CardInput): Promise<PaymentDto> {
    const card = Card.create(cardInput, this.clock.now());

    const payment = await this.tx.run(async () => {
      const order = await this.orders.lockOrderForPayment(orderId, actor);
      if (!order) throw new PaymentOrderNotFoundError(orderId);
      assertOrderPayable(order);

      const paymentId = this.ids.next();
      const result = await this.gateway.charge({
        amountKopecks: order.amountKopecks,
        currency: 'RUB',
        card,
        description: `Order ${order.orderId}`,
        idempotencyKey: paymentId,
      });
      const payment = Payment.fromGatewayResult({ id: paymentId, order, payerId: actor.userId, card, result, now: this.clock.now() });
      await this.payments.add(payment);
      if (payment.succeeded) {
        await this.orders.markOrderPaid(order.orderId, payment.id);
      }
      return payment;
    });

    // Отказ фиксируется в истории платежей (транзакция уже закоммичена), заказ остаётся неоплаченным.
    if (!payment.succeeded) {
      throw new PaymentDeclinedError(payment.id, payment.failureReason ?? 'declined');
    }
    return toPaymentDto(payment);
  }
}
