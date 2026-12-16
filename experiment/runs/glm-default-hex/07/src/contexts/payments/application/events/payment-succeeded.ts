import { DomainEvent } from '../../../../shared/domain/events';
import { Currency, MinorUnits } from '../../../../shared/domain/money';

/**
 * Integration contract of the payments context. Other contexts subscribe by
 * this event name and read `payload.orderId` — they never import payments
 * internals beyond this file. The payment (and thus the event) is always in
 * the order's currency.
 */

export const PAYMENT_SUCCEEDED_EVENT = 'payments.payment-succeeded';

export type PaymentSucceededPayload = {
  orderId: string;
  paymentId: string;
  amountMinor: MinorUnits;
  currency: Currency;
};

export class PaymentSucceededEvent implements DomainEvent {
  readonly name = PAYMENT_SUCCEEDED_EVENT;
  readonly occurredAt: Date;

  constructor(public readonly payload: PaymentSucceededPayload) {
    this.occurredAt = new Date();
  }
}
