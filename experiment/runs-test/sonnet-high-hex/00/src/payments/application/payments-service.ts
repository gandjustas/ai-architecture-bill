import { Clock, IdGenerator } from '../../shared/kernel/ports';
import { requireInteger } from '../../shared/kernel/validation';
import { Card } from '../domain/card';
import { Payment } from '../domain/payment';
import { ChargeRequest, ChargeResult, PaymentsApi } from '../index';
import { CardProcessor, PaymentRepository } from './ports';

/** Implementation of the payments context's public API. */
export class PaymentsService implements PaymentsApi {
  constructor(
    private readonly deps: {
      payments: PaymentRepository;
      processor: CardProcessor;
      ids: IdGenerator;
      clock: Clock;
    },
  ) {}

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    const amountKopecks = requireInteger(request.amountKopecks, 'amountKopecks', { min: 1 });
    const now = this.deps.clock.now();
    const card = Card.create(request.card, now);
    const paymentId = this.deps.ids.next();

    const authorization = await this.deps.processor.authorize({
      amountKopecks,
      card,
      reference: paymentId,
    });

    const payment = Payment.record({
      id: paymentId,
      orderId: request.orderId,
      amountKopecks,
      status: authorization.approved ? 'approved' : 'declined',
      cardLast4: card.last4,
      declineReason: authorization.approved ? null : (authorization.declineReason ?? 'declined'),
      createdAt: now,
    });
    await this.deps.payments.add(payment);

    return {
      paymentId: payment.id,
      approved: payment.approved,
      declineReason: payment.declineReason ?? undefined,
    };
  }
}
