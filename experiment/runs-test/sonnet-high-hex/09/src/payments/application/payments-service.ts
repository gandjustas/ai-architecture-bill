import { notFoundError, validationError } from '../../shared/kernel/errors';
import { parseCurrency } from '../../shared/kernel/money';
import { normalizeRegion } from '../../shared/kernel/region';
import { Clock, IdGenerator } from '../../shared/kernel/ports';
import { requireInteger, requireText } from '../../shared/kernel/validation';
import { Payment } from '../domain/payment';
import { Refund } from '../domain/refund';
import {
  ChargeRequest,
  ChargeResult,
  PaymentsApi,
  RefundedPayment,
  RefundRequest,
  RefundResult,
} from '../index';
import { PaymentMethodStrategy } from './payment-methods';
import { PaymentRepository, RefundRepository } from './ports';

const MAX_REFUND_REASON_LENGTH = 500;

/** Implementation of the payments context's public API. */
export class PaymentsService implements PaymentsApi {
  private readonly methods: Map<string, PaymentMethodStrategy>;

  constructor(
    private readonly deps: {
      payments: PaymentRepository;
      refunds: RefundRepository;
      methods: PaymentMethodStrategy[];
      ids: IdGenerator;
      clock: Clock;
    },
  ) {
    this.methods = new Map(deps.methods.map((m) => [m.type, m]));
  }

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    const amountKopecks = requireInteger(request.amountKopecks, 'amountKopecks', { min: 1 });
    const currency = parseCurrency(request.currency);
    const region = request.region === undefined || request.region === null ? null : normalizeRegion(request.region);
    const strategy = this.methods.get(String(request.method?.type));
    if (!strategy) {
      throw validationError(
        'unsupported_payment_method',
        `payment method must be one of: ${[...this.methods.keys()].join(', ')}`,
      );
    }
    const now = this.deps.clock.now();
    const paymentId = this.deps.ids.next();

    const outcome = await strategy.pay({ amountKopecks, currency, paymentId, now }, request.method);

    const payment = Payment.record({
      id: paymentId,
      orderId: request.orderId,
      amountKopecks,
      currency,
      method: strategy.type,
      status: outcome.approved ? 'approved' : 'declined',
      cardLast4: outcome.cardLast4 ?? null,
      payerEmail: outcome.payerEmail ?? null,
      externalReference: outcome.externalReference ?? null,
      declineReason: outcome.approved ? null : (outcome.declineReason ?? 'declined'),
      region,
      createdAt: now,
    });
    await this.deps.payments.add(payment);

    return {
      paymentId: payment.id,
      method: payment.method,
      currency: payment.currency,
      approved: payment.approved,
      declineReason: payment.declineReason ?? undefined,
    };
  }

  async refund(request: RefundRequest): Promise<RefundResult> {
    const reason = requireText(request.reason, 'reason', MAX_REFUND_REASON_LENGTH);
    const payments = await this.deps.payments.findApprovedByOrderId(request.orderId);
    if (payments.length === 0) {
      throw notFoundError('payment_not_found', 'The order has no approved payment to refund');
    }
    for (const payment of payments) {
      if (!this.methods.has(payment.method)) {
        throw validationError('unsupported_payment_method', `no provider for "${payment.method}" payments`);
      }
    }

    // payments returned by an earlier attempt are not returned again
    const earlier = new Map<string, Refund>();
    for (const refund of await this.deps.refunds.findByOrderId(request.orderId)) {
      if (refund.succeeded) {
        earlier.set(refund.paymentId, refund);
      }
    }

    const returned: RefundedPayment[] = [];
    let failureReason: string | undefined;
    for (const payment of payments) {
      let refund = earlier.get(payment.id);
      if (!refund) {
        const strategy = this.methods.get(payment.method) as PaymentMethodStrategy;
        const outcome = await strategy.refund(payment, reason);
        refund = Refund.record({
          id: this.deps.ids.next(),
          paymentId: payment.id,
          orderId: payment.orderId,
          amountKopecks: payment.amountKopecks,
          currency: payment.currency,
          method: payment.method,
          status: outcome.succeeded ? 'succeeded' : 'failed',
          externalReference: outcome.externalReference ?? null,
          failureReason: outcome.succeeded ? null : (outcome.failureReason ?? 'refund_failed'),
          reason,
          createdAt: this.deps.clock.now(),
        });
        await this.deps.refunds.add(refund);
      }
      if (refund.succeeded) {
        returned.push({
          refundId: refund.id,
          paymentId: payment.id,
          method: refund.method,
          amountKopecks: refund.amountKopecks,
          currency: refund.currency,
        });
      } else {
        // keep going: the other providers may still return their share
        failureReason ??= refund.failureReason ?? 'refund_failed';
      }
    }
    return { succeeded: failureReason === undefined, refunds: returned, failureReason };
  }
}
