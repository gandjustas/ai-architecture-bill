import { Actor, can } from '../../shared/domain/actor';
import { conflict, paymentFailed, validation } from '../../shared/domain/errors';
import { Clock, IdGenerator } from '../../shared/application/ports';
import { Currency } from '../../shared/domain/currency';
import { assertPayableAmount, Payment } from '../domain/Payment';
import { OrdersPort, PaymentMethodProcessor, PaymentRepository } from './ports';

export interface PayOrderResult {
  payment: Payment;
  order: { status: 'pending' | 'paid'; totalCents: number; paidCents: number; remainingCents: number };
}

export class PayOrder {
  private processors: Map<string, PaymentMethodProcessor>;
  constructor(
    private orders: OrdersPort, processors: PaymentMethodProcessor[], private payments: PaymentRepository,
    private ids: IdGenerator, private clock: Clock
  ) {
    this.processors = new Map(processors.map((p) => [p.method, p]));
  }

  /**
   * An order may be paid in several parts, by different methods.
   * input: { method?: 'card' | 'paypal', card?: {...}, paypal?: {...}, amountCents?: number }.
   * amountCents defaults to the whole remaining balance and may never exceed it (no overpayment).
   */
  async execute(actor: Actor, orderId: string, input: any): Promise<PayOrderResult> {
    const method = input?.method ?? 'card';
    const processor = typeof method === 'string' ? this.processors.get(method) : undefined;
    if (!processor) throw validation(`unsupported payment method; use one of: ${[...this.processors.keys()].join(', ')}`);
    const prepared = processor.prepare(input[method], this.clock.now());
    const order = await this.orders.getPayable(actor, orderId);
    assertPayableAmount(order.totalCents, order.currency);

    const remaining = order.totalCents - order.paidCents;
    const amount = input?.amountCents === undefined ? remaining : input.amountCents;
    if (typeof amount !== 'number' || !Number.isInteger(amount) || amount <= 0) throw validation('amountCents must be a positive integer');
    if (amount > remaining) throw validation(`amount exceeds the unpaid balance of the order (${remaining})`, 'overpayment');

    const id = this.ids.next();
    const base = {
      id, orderId: order.id, userId: actor.userId, amountCents: amount, currency: order.currency, region: order.region,
      method, detail: prepared.label, createdAt: this.clock.now()
    };
    const result = await processor.charge({ amountCents: amount, currency: order.currency, payment: prepared, idempotencyKey: id });
    if (!result.success) {
      await this.payments.save({ ...base, status: 'failed', gatewayRef: null, failureReason: result.reason, refundedCents: 0 });
      throw paymentFailed(result.reason ?? 'payment declined');
    }
    // Atomically adds the amount to the order; refuses if the order was cancelled/paid or would be overpaid meanwhile.
    const recorded = await this.orders.recordPayment(order.id, amount);
    if (!recorded) {
      await processor.refund({ reference: result.reference!, amountCents: amount, currency: order.currency, reason: 'order no longer payable' });
      await this.payments.save({ ...base, status: 'refunded', gatewayRef: result.reference, failureReason: 'order no longer payable', refundedCents: amount });
      throw conflict('order is no longer payable', 'invalid_status');
    }
    const payment: Payment = { ...base, status: 'succeeded', gatewayRef: result.reference, failureReason: null, refundedCents: 0 };
    await this.payments.save(payment);
    return {
      payment,
      order: {
        status: recorded.status, totalCents: order.totalCents, paidCents: recorded.paidCents,
        remainingCents: order.totalCents - recorded.paidCents
      }
    };
  }
}

/** Support and administrators see every payment; everyone else only their own. Read-only. */
export class ListPayments {
  constructor(private payments: PaymentRepository) {}
  async execute(actor: Actor, orderId?: string): Promise<Payment[]> {
    let list: Payment[];
    if (orderId) list = await this.payments.findByOrder(orderId);
    else if (actor.role === 'admin') list = await this.payments.listAll();
    else {
      list = await this.payments.listByUser(actor.userId);
      if (actor.role === 'support' && actor.region) {
        const regional = await this.payments.listByRegion(actor.region);
        list = [...new Map([...list, ...regional].map((p) => [p.id, p])).values()].sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime());
      }
    }
    return list.filter((p) => can.viewPayment(actor, p));
  }
}

export interface RefundSummary {
  refundedCents: number;
  currency: Currency | null;
  /** Distinct methods of the refunded payments. */
  methods: string[];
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

  /**
   * Refunds money of the order through the providers that took it, in the order the payments were made
   * (a payment is used up before the next one is touched; each provider only gets back what it received).
   * amountCents omitted = refund everything still refundable (used when an order is cancelled).
   * A failing provider call does not stop the others; the caller compares refundedCents with what it asked for.
   * Refunded amounts are tracked per payment, so the call can safely be repeated.
   */
  async execute(orderId: string, reason: string, amountCents?: number): Promise<RefundSummary> {
    const summary: RefundSummary = { refundedCents: 0, currency: null, methods: [] };
    let left = amountCents ?? Number.POSITIVE_INFINITY;
    for (const payment of await this.payments.listSucceededByOrder(orderId)) {
      if (left <= 0) break;
      const processor = this.processors.get(payment.method);
      const take = Math.min(left, payment.amountCents - payment.refundedCents);
      if (!processor || !payment.gatewayRef || take <= 0) continue;
      let ref: string;
      try {
        ref = await processor.refund({ reference: payment.gatewayRef, amountCents: take, currency: payment.currency, reason });
      } catch {
        continue;
      }
      const ok = await this.payments.recordRefund({
        id: this.ids.next(), paymentId: payment.id, orderId, amountCents: take, currency: payment.currency,
        method: payment.method, gatewayRef: ref, reason, createdAt: this.clock.now()
      });
      if (!ok) continue;
      left -= take;
      summary.refundedCents += take;
      summary.currency = payment.currency;
      if (!summary.methods.includes(payment.method)) summary.methods.push(payment.method);
    }
    return summary;
  }
}
