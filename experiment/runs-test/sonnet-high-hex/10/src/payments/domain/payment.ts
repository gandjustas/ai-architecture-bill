import { Currency } from '../../shared/kernel/money';
import { requireInteger } from '../../shared/kernel/validation';

export type PaymentStatus = 'approved' | 'declined';
export type PaymentMethodType = 'card' | 'paypal';

export interface PaymentProps {
  readonly id: string;
  readonly orderId: string;
  /** Amount in minor units of `currency`. */
  readonly amountKopecks: number;
  readonly currency: Currency;
  readonly method: PaymentMethodType;
  readonly status: PaymentStatus;
  /** Card payments only. Never the full number. */
  readonly cardLast4: string | null;
  /** PayPal payments only. */
  readonly payerEmail: string | null;
  /** PayPal order id of the external transaction (PayPal payments only). */
  readonly externalReference: string | null;
  readonly declineReason: string | null;
  /** The delivery region of the paid order (normalized), copied when the payment is made. */
  readonly region: string | null;
  readonly createdAt: Date;
}

export class Payment {
  private constructor(readonly props: PaymentProps) {}

  static record(props: PaymentProps): Payment {
    requireInteger(props.amountKopecks, 'amountKopecks', { min: 1 });
    return new Payment(props);
  }

  get id(): string {
    return this.props.id;
  }
  get orderId(): string {
    return this.props.orderId;
  }
  get amountKopecks(): number {
    return this.props.amountKopecks;
  }
  get currency(): Currency {
    return this.props.currency;
  }
  get method(): PaymentMethodType {
    return this.props.method;
  }
  get status(): PaymentStatus {
    return this.props.status;
  }
  get cardLast4(): string | null {
    return this.props.cardLast4;
  }
  get payerEmail(): string | null {
    return this.props.payerEmail;
  }
  get externalReference(): string | null {
    return this.props.externalReference;
  }
  get declineReason(): string | null {
    return this.props.declineReason;
  }
  get region(): string | null {
    return this.props.region;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
  get approved(): boolean {
    return this.props.status === 'approved';
  }
}
