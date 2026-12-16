import { ValidationError } from '../../shared/domain/errors';
import { requireNonBlank } from '../../shared/domain/Guard';
import { Money } from '../../shared/domain/Money';
import type { CardBrand, CardDetails } from './CardDetails';

export type PaymentStatus = 'succeeded' | 'declined';

export interface PaymentSnapshot {
  readonly id: string;
  readonly orderId: string;
  readonly amountKopecks: number;
  readonly status: PaymentStatus;
  readonly cardBrand: CardBrand;
  readonly cardLast4: string;
  readonly providerTransactionId: string | null;
  readonly declineReason: string | null;
  readonly createdAt: Date;
}

/** Попытка оплаты заказа картой. Неизменяема после создания. */
export class Payment {
  private constructor(private readonly s: PaymentSnapshot) {}

  static succeeded(p: {
    id: string;
    orderId: string;
    amount: Money;
    card: CardDetails;
    providerTransactionId: string;
    now: Date;
  }): Payment {
    if (p.amount.isZero()) throw new ValidationError('Payment amount must be greater than zero');
    return new Payment({
      id: p.id,
      orderId: p.orderId,
      amountKopecks: p.amount.kopecks,
      status: 'succeeded',
      cardBrand: p.card.brand,
      cardLast4: p.card.last4,
      providerTransactionId: requireNonBlank(p.providerTransactionId, 'providerTransactionId', 200),
      declineReason: null,
      createdAt: p.now,
    });
  }

  static declined(p: { id: string; orderId: string; amount: Money; card: CardDetails; reason: string; now: Date }): Payment {
    return new Payment({
      id: p.id,
      orderId: p.orderId,
      amountKopecks: p.amount.kopecks,
      status: 'declined',
      cardBrand: p.card.brand,
      cardLast4: p.card.last4,
      providerTransactionId: null,
      declineReason: requireNonBlank(p.reason, 'reason', 200),
      createdAt: p.now,
    });
  }

  static restore(snapshot: PaymentSnapshot): Payment {
    return new Payment({ ...snapshot });
  }

  get id(): string {
    return this.s.id;
  }

  get orderId(): string {
    return this.s.orderId;
  }

  get amount(): Money {
    return Money.ofKopecks(this.s.amountKopecks);
  }

  get status(): PaymentStatus {
    return this.s.status;
  }

  isSucceeded(): boolean {
    return this.s.status === 'succeeded';
  }

  toSnapshot(): PaymentSnapshot {
    return { ...this.s };
  }
}
