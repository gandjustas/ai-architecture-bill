import { Actor, can } from '../../shared/domain/actor';
import { conflict, paymentFailed, validation } from '../../shared/domain/errors';
import { Clock, IdGenerator } from '../../shared/application/ports';
import { Currency } from '../../shared/domain/currency';
import { assertPayableAmount, Payment } from '../domain/Payment';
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
    assertPayableAmount(order.totalCents, order.currency);
    const id = this.ids.next();
    const base = {
      id, orderId: order.id, userId: actor.userId, amountCents: order.totalCents, currency: order.currency,
      method, detail: prepared.label, createdAt: this.clock.now()
    };
    const result = await processor.charge({ amountCents: order.totalCents, currency: order.currency, payment: prepared, idempotencyKey: id });
    if (!result.success) {
      await this.payments.save({ ...base, status: 'failed', gatewayRef: null, failureReason: result.reason });
      throw paymentFailed(result.reason ?? 'payment declined');
    }
    if (!(await this.orders.markPaid(order.id))) {
      await processor.refund({ reference: result.reference!, amountCents: order.totalCents, currency: order.currency, reason: 'order no longer payable' });
      await this.payments.save({ ...base, status: 'refunded', gatewayRef: result.reference, failureReason: 'order no longer payable' });
      throw conflict('order is no longer payable', 'invalid_status');
    }
    const payment: Payment = { ...base, status: 'succeeded', gatewayRef: result.reference, failureReason: null };
    await this.payments.save(payment);
    return payment;
  }
}

/** Support and administrators see every payment; everyone else only their own. Read-only. */
export class ListPayments {
  constructor(private payments: PaymentRepository) {}
  execute(actor: Actor, orderId?: string): Promise<Payment[]> {
    return (async () => {
      const list = orderId
        ? await this.payments.findByOrder(orderId)
        : can.viewAllPayments(actor) ? await this.payments.listAll() : await this.payments.listByUser(actor.userId);
      return can.viewAllPayments(actor) ? list : list.filter((p) => p.userId === actor.userId);
    })();
  }
}

/** Public API of the payments context for the orders context (consumed through an adapter). */
export class RefundOrderPayment {
  private processors: Map<string, PaymentMethodProcessor>;
  constructor(
    processors: PaymentMethodProcessor[], private payments: PaymentRepository,
    private ids: IdGenerator, private clock: Clock
  ) {
    this.processors = new Map(processors.map((p) => [p.method, p]));
  }
  /** Refunds the successful payment through the provider that took the money. */
  async execute(orderId: string, reason: string): Promise<{ amountCents: number; currency: Currency; method: string }> {
    const payment = await this.payments.findSucceededByOrder(orderId);
    if (!payment || !payment.gatewayRef) throw conflict('no successful payment to refund', 'no_payment');
    const processor = this.processors.get(payment.method);
    if (!processor) throw conflict(`payment method ${payment.method} is not supported for refunds`, 'refund_failed');
    let ref: string;
    try {
      ref = await processor.refund({ reference: payment.gatewayRef, amountCents: payment.amountCents, currency: payment.currency, reason });
    } catch {
      throw conflict('payment provider failed to process the refund', 'refund_failed');
    }
    const ok = await this.payments.recordRefund({
      id: this.ids.next(), paymentId: payment.id, orderId, amountCents: payment.amountCents, currency: payment.currency,
      method: payment.method, gatewayRef: ref, reason, createdAt: this.clock.now()
    });
    if (!ok) throw conflict('payment already refunded', 'refund_failed');
    return { amountCents: payment.amountCents, currency: payment.currency, method: payment.method };
  }
}
