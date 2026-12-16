import { validationError } from '../../shared/kernel/errors';
import { Clock, IdGenerator } from '../../shared/kernel/ports';
import { requireInteger } from '../../shared/kernel/validation';
import { Payment } from '../domain/payment';
import { ChargeRequest, ChargeResult, PaymentsApi } from '../index';
import { PaymentMethodStrategy } from './payment-methods';
import { PaymentRepository } from './ports';

/** Implementation of the payments context's public API. */
export class PaymentsService implements PaymentsApi {
  private readonly methods: Map<string, PaymentMethodStrategy>;

  constructor(
    private readonly deps: {
      payments: PaymentRepository;
      methods: PaymentMethodStrategy[];
      ids: IdGenerator;
      clock: Clock;
    },
  ) {
    this.methods = new Map(deps.methods.map((m) => [m.type, m]));
  }

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    const amountKopecks = requireInteger(request.amountKopecks, 'amountKopecks', { min: 1 });
    const strategy = this.methods.get(String(request.method?.type));
    if (!strategy) {
      throw validationError(
        'unsupported_payment_method',
        `payment method must be one of: ${[...this.methods.keys()].join(', ')}`,
      );
    }
    const now = this.deps.clock.now();
    const paymentId = this.deps.ids.next();

    const outcome = await strategy.pay({ amountKopecks, paymentId, now }, request.method);

    const payment = Payment.record({
      id: paymentId,
      orderId: request.orderId,
      amountKopecks,
      method: strategy.type,
      status: outcome.approved ? 'approved' : 'declined',
      cardLast4: outcome.cardLast4 ?? null,
      payerEmail: outcome.payerEmail ?? null,
      externalReference: outcome.externalReference ?? null,
      declineReason: outcome.approved ? null : (outcome.declineReason ?? 'declined'),
      createdAt: now,
    });
    await this.deps.payments.add(payment);

    return {
      paymentId: payment.id,
      method: payment.method,
      approved: payment.approved,
      declineReason: payment.declineReason ?? undefined,
    };
  }
}
