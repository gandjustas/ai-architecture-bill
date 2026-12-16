import { DomainEvent } from '../../../../shared/domain/events';
import { Currency, MinorUnits } from '../../../../shared/domain/money';

/**
 * Integration contract of the payments context. Published when a successful
 * payment makes the order FULLY paid — the sum of the order's successful
 * payments reaches the order's post-discount total. The orders context
 * subscribes by this event name and marks the order as paid; it reads only
 * `payload.orderId`. Partial payments that do not complete the order do not
 * fire this event.
 */

export const PAYMENT_SUCCEEDED_EVENT = 'payments.payment-succeeded';

export type PaymentSucceededPayload = {
  orderId: string;
  paymentId: string;
  amountMinor: MinorUnits;
  currency: Currency;
  /** Sum of all the order's successful payments after this one. */
  confirmedTotalMinor: MinorUnits;
  orderTotalMinor: MinorUnits;
};

export class PaymentSucceededEvent implements DomainEvent {
  readonly name = PAYMENT_SUCCEEDED_EVENT;
  readonly occurredAt: Date;

  constructor(public readonly payload: PaymentSucceededPayload) {
    this.occurredAt = new Date();
  }
}
