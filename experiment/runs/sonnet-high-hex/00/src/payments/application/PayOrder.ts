import { NotFoundError } from '../../shared/kernel/errors';
import { Clock, EventBus, IdGenerator } from '../../shared/kernel/ports';
import { Principal } from '../../shared/kernel/principal';
import { CardDetails, CardInput } from '../domain/CardDetails';
import { Payment, PaymentStatus } from '../domain/Payment';
import { PAYMENT_FAILED, PAYMENT_SUCCEEDED, PaymentFailed, PaymentSucceeded } from '../public-events';
import { CardPaymentGateway, ChargeResult, OrderPaymentPort, PaymentRepository } from './ports';

export interface PaymentView {
  id: string;
  orderId: string;
  amountKopecks: number;
  status: PaymentStatus;
  cardLast4: string;
  failureReason: string | null;
}

export function toPaymentView(payment: Payment): PaymentView {
  return {
    id: payment.id,
    orderId: payment.orderId,
    amountKopecks: payment.amountKopecks,
    status: payment.status,
    cardLast4: payment.cardLast4,
    failureReason: payment.failureReason,
  };
}

/**
 * Оплата заказа картой.
 * 1) валидируем карту; 2) просим orders заблокировать заказ под оплату;
 * 3) списываем деньги через шлюз; 4) сохраняем платёж и публикуем событие,
 * по которому orders переведёт заказ в PAID (или вернёт в ожидание оплаты).
 */
export class PayOrder {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly orders: OrderPaymentPort,
    private readonly gateway: CardPaymentGateway,
    private readonly events: EventBus,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(principal: Principal, input: { orderId: string; card: CardInput }): Promise<PaymentView> {
    const card = CardDetails.create(input.card, this.clock.now());
    const { amountKopecks } = await this.orders.beginPayment(input.orderId, principal.userId);

    const payment = Payment.initiate({
      id: this.ids.next(),
      orderId: input.orderId,
      customerId: principal.userId,
      amountKopecks,
      cardLast4: card.last4,
      createdAt: this.clock.now(),
    });
    await this.payments.save(payment);

    let result: ChargeResult;
    try {
      result = await this.gateway.charge({
        paymentId: payment.id,
        amountKopecks,
        card: { number: card.number, expMonth: card.expMonth, expYear: card.expYear, cvc: card.cvc },
      });
    } catch {
      result = { approved: false, reason: 'Payment gateway is unavailable' };
    }

    const now = this.clock.now();
    if (result.approved) {
      payment.succeed(result.transactionId, now);
      await this.payments.save(payment);
      const event: PaymentSucceeded = {
        type: PAYMENT_SUCCEEDED,
        occurredAt: now,
        paymentId: payment.id,
        orderId: payment.orderId,
        amountKopecks,
      };
      await this.events.publish(event);
    } else {
      payment.fail(result.reason, now);
      await this.payments.save(payment);
      const event: PaymentFailed = {
        type: PAYMENT_FAILED,
        occurredAt: now,
        paymentId: payment.id,
        orderId: payment.orderId,
        reason: result.reason,
      };
      await this.events.publish(event);
    }
    return toPaymentView(payment);
  }
}

export class GetPayment {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(principal: Principal, paymentId: string): Promise<PaymentView> {
    const payment = await this.payments.findById(paymentId);
    // Чужой платёж не раскрываем: для всех, кроме администратора, он «не найден»
    if (!payment || (principal.role !== 'admin' && payment.customerId !== principal.userId)) {
      throw new NotFoundError('Payment not found');
    }
    return toPaymentView(payment);
  }
}
