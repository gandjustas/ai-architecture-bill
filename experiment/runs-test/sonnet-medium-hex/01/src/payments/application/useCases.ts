import { Actor } from '../../shared/domain/actor';
import { conflict, paymentFailed, validation } from '../../shared/domain/errors';
import { Clock, IdGenerator } from '../../shared/application/ports';
import { Payment } from '../domain/Payment';
import { OrdersPort, PaymentMethodProcessor, PaymentRepository } from './ports';

export class PayOrder {
  private processors: Map<string, PaymentMethodProcessor>;
  constructor(
    private orders: OrdersPort, processors: PaymentMethodProcessor[], private payments: PaymentRepository,
    private ids: IdGenerator, private clock: Clock
  ) {
    this.processors = new Map(processors.map((p) => [p.method, p]));
  }

  /** input: { method?: 'card' | 'paypal', card?: {...}, paypal?: {...} }; method defaults to card. */
  async execute(actor: Actor, orderId: string, input: any): Promise<Payment> {
    const method = input?.method ?? 'card';
    const processor = typeof method === 'string' ? this.processors.get(method) : undefined;
    if (!processor) throw validation(`unsupported payment method; use one of: ${[...this.processors.keys()].join(', ')}`);
    const prepared = processor.prepare(input[method], this.clock.now());
    const order = await this.orders.getPayable(actor, orderId);
    const id = this.ids.next();
    const base = {
      id, orderId: order.id, userId: actor.userId, amountCents: order.totalCents,
      method, detail: prepared.label, createdAt: this.clock.now()
    };
    const result = await processor.charge({ amountCents: order.totalCents, payment: prepared, idempotencyKey: id });
    if (!result.success) {
      await this.payments.save({ ...base, status: 'failed', gatewayRef: null, failureReason: result.reason });
      throw paymentFailed(result.reason ?? 'payment declined');
    }
    if (!(await this.orders.markPaid(order.id))) {
      await processor.refund(result.reference!);
      await this.payments.save({ ...base, status: 'refunded', gatewayRef: result.reference, failureReason: 'order no longer payable' });
      throw conflict('order is no longer payable', 'invalid_status');
    }
    const payment: Payment = { ...base, status: 'succeeded', gatewayRef: result.reference, failureReason: null };
    await this.payments.save(payment);
    return payment;
  }
}
