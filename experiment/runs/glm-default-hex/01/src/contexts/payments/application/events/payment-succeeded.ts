import { DomainEvent } from '../../../../shared/domain/events';
import { Kopecks } from '../../../../shared/domain/money';

/**
 * Integration contract of the payments context. Other contexts subscribe by
 * this event name and read `payload.orderId` — they never import payments
 * internals beyond this file.
 */

export const PAYMENT_SUCCEEDED_EVENT = 'payments.payment-succeeded';

export type PaymentSucceededPayload = {
  orderId: string;
  paymentId: string;
  amountKopecks: Kopecks;
};

export class PaymentSucceededEvent implements DomainEvent {
  readonly name = PAYMENT_SUCCEEDED_EVENT;
  readonly occurredAt: Date;

  constructor(public readonly payload: PaymentSucceededPayload) {
    this.occurredAt = new Date();
  }
}
