import { randomUUID } from 'node:crypto';
import { EventBus } from '../../../shared/application/event-bus';
import { Currency } from '../../../shared/domain/money';
import { Payment, PaymentMethod } from '../domain/payment';
import { PAYMENT_SUCCEEDED_EVENT, PaymentSucceededEvent } from './events';
import { PaymentRepository } from './ports/payment-repository';

export interface RecordPaymentInput {
  orderId: string;
  amountKopecks: number;
  currency: Currency;
  method: PaymentMethod;
  providerReference: string | null;
  approved: boolean;
}

export class PaymentRecorder {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly events: EventBus
  ) {}

  async record(input: RecordPaymentInput): Promise<Payment> {
    const payment: Payment = {
      id: randomUUID(),
      orderId: input.orderId,
      amountKopecks: input.amountKopecks,
      currency: input.currency,
      method: input.method,
      providerReference: input.providerReference,
      status: input.approved ? 'succeeded' : 'failed',
      createdAt: new Date(),
    };
    await this.payments.add(payment);

    if (payment.status === 'succeeded') {
      const event: PaymentSucceededEvent = {
        type: PAYMENT_SUCCEEDED_EVENT,
        occurredAt: new Date(),
        orderId: payment.orderId,
        paymentId: payment.id,
      };
      await this.events.publish(event);
    }
    return payment;
  }
}
