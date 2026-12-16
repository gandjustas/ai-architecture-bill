import { Actor } from '../../shared/domain/actor';
import { conflict, paymentFailed } from '../../shared/domain/errors';
import { Clock, IdGenerator } from '../../shared/application/ports';
import { parseCard, Payment } from '../domain/Payment';
import { OrdersPort, PaymentGateway, PaymentRepository } from './ports';

export class PayOrder {
  constructor(
    private orders: OrdersPort, private gateway: PaymentGateway, private payments: PaymentRepository,
    private ids: IdGenerator, private clock: Clock
  ) {}

  async execute(actor: Actor, orderId: string, cardInput: unknown): Promise<Payment> {
    const card = parseCard(cardInput, this.clock.now());
    const order = await this.orders.getPayable(actor, orderId);
    const id = this.ids.next();
    const base = {
      id, orderId: order.id, userId: actor.userId, amountCents: order.totalCents,
      cardLast4: card.number.slice(-4), createdAt: this.clock.now()
    };
    const result = await this.gateway.charge({ amountCents: order.totalCents, card, idempotencyKey: id });
    if (!result.success) {
      await this.payments.save({ ...base, status: 'failed', gatewayRef: null, failureReason: result.reason });
      throw paymentFailed(result.reason ?? 'payment declined');
    }
    if (!(await this.orders.markPaid(order.id))) {
      // order was cancelled (or paid) while we were charging: give the money back
      await this.gateway.refund(result.reference!);
      await this.payments.save({ ...base, status: 'refunded', gatewayRef: result.reference, failureReason: 'order no longer payable' });
      throw conflict('order is no longer payable', 'invalid_status');
    }
    const payment: Payment = { ...base, status: 'succeeded', gatewayRef: result.reference, failureReason: null };
    await this.payments.save(payment);
    return payment;
  }
}
