import { conflict, validation } from '../../shared/domain/errors';
import { assertKopecks, Currency, Kopecks, parseCurrency } from '../../shared/domain/money';

export type PaymentMethod = 'card' | 'paypal';
export type PaymentStatus = 'pending' | 'succeeded' | 'declined' | 'refunded';

export const PAYMENT_METHODS: readonly PaymentMethod[] = ['card', 'paypal'];

export function parsePaymentMethod(value: unknown): PaymentMethod {
  if (value === undefined || value === null) return 'card';
  if (typeof value === 'string' && (PAYMENT_METHODS as readonly string[]).includes(value)) return value as PaymentMethod;
  throw validation(`payment method must be one of: ${PAYMENT_METHODS.join(', ')}`);
}

/** Card details value object. The full number is never persisted. */
export class CardDetails {
  private constructor(
    readonly number: string,
    readonly expMonth: number,
    readonly expYear: number,
    readonly cvc: string,
  ) {}

  static create(input: { number: unknown; expMonth: unknown; expYear: unknown; cvc: unknown }, now: Date): CardDetails {
    const number = typeof input.number === 'string' ? input.number.replace(/[\s-]/g, '') : '';
    if (!/^\d{12,19}$/.test(number) || !CardDetails.luhn(number)) throw validation('card number is invalid');
    const month = Number(input.expMonth);
    const year = Number(input.expYear);
    if (!Number.isInteger(month) || month < 1 || month > 12) throw validation('card expiry month is invalid');
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw validation('card expiry year is invalid');
    const expiresAfter = new Date(Date.UTC(year, month, 1)); // first day after the expiry month
    if (expiresAfter <= now) throw validation('card is expired');
    const cvc = typeof input.cvc === 'string' ? input.cvc : String(input.cvc ?? '');
    if (!/^\d{3,4}$/.test(cvc)) throw validation('card cvc is invalid');
    return new CardDetails(number, month, year, cvc);
  }

  get last4(): string {
    return this.number.slice(-4);
  }

  private static luhn(digits: string): boolean {
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      let d = Number(digits[digits.length - 1 - i]);
      if (i % 2 === 1) {
        d *= 2;
        if (d > 9) d -= 9;
      }
      sum += d;
    }
    return sum % 10 === 0;
  }
}

export interface PaymentProps {
  id: string;
  orderId: string;
  method: PaymentMethod;
  /** In minor units of `currency` (always the currency of the order). */
  amountKopecks: Kopecks;
  currency: Currency;
  status: PaymentStatus;
  /** Part of the amount already returned; the status becomes "refunded" once all of it is. */
  refundedKopecks: Kopecks;
  /** Card payments only. */
  cardLast4: string | null;
  /** PayPal payments only: provider-side order id and the buyer approval link. */
  providerReference: string | null;
  approvalUrl: string | null;
  /** Id of the completed charge/capture at the provider. */
  transactionId: string | null;
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface NewPayment {
  id: string;
  orderId: string;
  amountKopecks: number;
  currency: string;
  now: Date;
}

export class Payment {
  private constructor(private readonly props: PaymentProps) {}

  /** Card payment: charged synchronously, so it is created already settled. */
  static card(p: NewPayment & { cardLast4: string; result: { approved: true; transactionId: string } | { approved: false; reason: string } }): Payment {
    assertKopecks(p.amountKopecks);
    return new Payment({
      id: p.id,
      orderId: p.orderId,
      method: 'card',
      amountKopecks: p.amountKopecks,
      currency: parseCurrency(p.currency),
      status: p.result.approved ? 'succeeded' : 'declined',
      refundedKopecks: 0,
      cardLast4: p.cardLast4,
      providerReference: null,
      approvalUrl: null,
      transactionId: p.result.approved ? p.result.transactionId : null,
      failureReason: p.result.approved ? null : p.result.reason,
      createdAt: p.now,
      updatedAt: p.now,
    });
  }

  /** PayPal payment: starts pending until the buyer approves it at PayPal and it is captured. */
  static paypal(p: NewPayment & { providerReference: string; approvalUrl: string }): Payment {
    assertKopecks(p.amountKopecks);
    return new Payment({
      id: p.id,
      orderId: p.orderId,
      method: 'paypal',
      amountKopecks: p.amountKopecks,
      currency: parseCurrency(p.currency),
      status: 'pending',
      refundedKopecks: 0,
      cardLast4: null,
      providerReference: p.providerReference,
      approvalUrl: p.approvalUrl,
      transactionId: null,
      failureReason: null,
      createdAt: p.now,
      updatedAt: p.now,
    });
  }

  static restore(props: PaymentProps): Payment {
    return new Payment({ ...props });
  }

  get id() {
    return this.props.id;
  }
  get orderId() {
    return this.props.orderId;
  }
  get method() {
    return this.props.method;
  }
  get amountKopecks() {
    return this.props.amountKopecks;
  }
  get currency() {
    return this.props.currency;
  }
  get status() {
    return this.props.status;
  }
  get refundedKopecks() {
    return this.props.refundedKopecks;
  }
  /** What can still be returned from this payment. */
  get refundableKopecks(): Kopecks {
    return this.props.status === 'succeeded' ? this.props.amountKopecks - this.props.refundedKopecks : 0;
  }
  get cardLast4() {
    return this.props.cardLast4;
  }
  get providerReference() {
    return this.props.providerReference;
  }
  get approvalUrl() {
    return this.props.approvalUrl;
  }
  get transactionId() {
    return this.props.transactionId;
  }
  get failureReason() {
    return this.props.failureReason;
  }
  get createdAt() {
    return this.props.createdAt;
  }
  get updatedAt() {
    return this.props.updatedAt;
  }
  get isSuccessful() {
    return this.props.status === 'succeeded';
  }

  assertPending(): void {
    if (this.props.status !== 'pending') throw conflict(`payment is already ${this.props.status}`);
  }

  succeed(transactionId: string, now: Date): void {
    this.assertPending();
    this.props.status = 'succeeded';
    this.props.transactionId = transactionId;
    this.props.updatedAt = now;
  }

  /**
   * Only a successful (captured) payment can be refunded; it may be refunded in several parts,
   * never more than its amount in total.
   */
  assertRefundable(amountKopecks: number = this.refundableKopecks): void {
    if (this.props.status === 'refunded') throw conflict('payment is already refunded');
    if (this.props.status !== 'succeeded') throw conflict(`payment in status ${this.props.status} cannot be refunded`);
    if (!this.props.transactionId) throw conflict('payment has no provider transaction to refund');
    assertKopecks(amountKopecks, 'amountKopecks');
    if (amountKopecks <= 0 || amountKopecks > this.refundableKopecks) {
      throw conflict(`refund amount must be between 1 and ${this.refundableKopecks}`);
    }
  }

  /** Registers a (partial) refund; when the whole amount is returned the payment becomes "refunded". */
  recordRefund(amountKopecks: number, now: Date): void {
    this.assertRefundable(amountKopecks);
    this.props.refundedKopecks += amountKopecks;
    if (this.props.refundedKopecks === this.props.amountKopecks) this.props.status = 'refunded';
    this.props.updatedAt = now;
  }

  decline(reason: string, now: Date): void {
    this.assertPending();
    this.props.status = 'declined';
    this.props.failureReason = reason;
    this.props.updatedAt = now;
  }
}
