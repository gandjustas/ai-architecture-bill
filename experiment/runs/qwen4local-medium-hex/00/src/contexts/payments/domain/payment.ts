import { DomainError } from '../../../shared/errors';
import { assertKopecks } from '../../../shared/money';

/**
 * bounded context: payments — доменная модель платежа.
 * Сумма хранится в копейках.
 */

export type PaymentStatus = 'pending' | 'succeeded' | 'failed';
export type PaymentId = string;

export interface PaymentSnapshot {
  id: PaymentId;
  orderId: string;
  amountKopecks: number;
  status: PaymentStatus;
  cardLast4: string | null;
  createdAt: Date;
}

export class Payment {
  private constructor(private readonly props: PaymentSnapshot) {}

  static create(input: {
    id: PaymentId;
    orderId: string;
    amountKopecks: number;
    cardNumber: string;
  }): Payment {
    const amount = assertKopecks(input.amountKopecks);
    if (amount === 0) {
      throw new DomainError('Сумма платежа должна быть больше нуля');
    }
    const digits = String(input.cardNumber ?? '').replace(/\D+/g, '');
    if (digits.length < 12 || digits.length > 19) {
      throw new DomainError('Некорректный номер карты');
    }
    return new Payment({
      id: input.id,
      orderId: input.orderId,
      amountKopecks: amount,
      status: 'pending',
      cardLast4: digits.slice(-4),
      createdAt: new Date(),
    });
  }

  static restore(snapshot: PaymentSnapshot): Payment {
    return new Payment(snapshot);
  }

  markSucceeded(): void {
    if (this.props.status !== 'pending') {
      throw new DomainError('Платёж уже обработан');
    }
    this.props.status = 'succeeded';
  }

  markFailed(): void {
    if (this.props.status !== 'pending') {
      throw new DomainError('Платёж уже обработан');
    }
    this.props.status = 'failed';
  }

  get id(): PaymentId {
    return this.props.id;
  }
  get orderId(): string {
    return this.props.orderId;
  }
  get amountKopecks(): number {
    return this.props.amountKopecks;
  }
  get status(): PaymentStatus {
    return this.props.status;
  }
  get cardLast4(): string | null {
    return this.props.cardLast4;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
}
