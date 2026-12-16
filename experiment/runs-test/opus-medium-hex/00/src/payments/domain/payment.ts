import { validation } from '../../shared/domain/errors';
import { assertKopecks, Kopecks } from '../../shared/domain/money';

export type PaymentStatus = 'succeeded' | 'declined';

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
  amountKopecks: Kopecks;
  status: PaymentStatus;
  cardLast4: string;
  gatewayTransactionId: string | null;
  failureReason: string | null;
  createdAt: Date;
}

export class Payment {
  private constructor(private readonly props: PaymentProps) {}

  static succeeded(p: { id: string; orderId: string; amountKopecks: number; cardLast4: string; transactionId: string; now: Date }): Payment {
    assertKopecks(p.amountKopecks);
    return new Payment({
      id: p.id,
      orderId: p.orderId,
      amountKopecks: p.amountKopecks,
      status: 'succeeded',
      cardLast4: p.cardLast4,
      gatewayTransactionId: p.transactionId,
      failureReason: null,
      createdAt: p.now,
    });
  }

  static declined(p: { id: string; orderId: string; amountKopecks: number; cardLast4: string; reason: string; now: Date }): Payment {
    assertKopecks(p.amountKopecks);
    return new Payment({
      id: p.id,
      orderId: p.orderId,
      amountKopecks: p.amountKopecks,
      status: 'declined',
      cardLast4: p.cardLast4,
      gatewayTransactionId: null,
      failureReason: p.reason,
      createdAt: p.now,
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
  get amountKopecks() {
    return this.props.amountKopecks;
  }
  get status() {
    return this.props.status;
  }
  get cardLast4() {
    return this.props.cardLast4;
  }
  get gatewayTransactionId() {
    return this.props.gatewayTransactionId;
  }
  get failureReason() {
    return this.props.failureReason;
  }
  get createdAt() {
    return this.props.createdAt;
  }
  get isSuccessful() {
    return this.props.status === 'succeeded';
  }
}
