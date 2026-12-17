import { DomainError } from '../../../shared/errors';
import { assertKopecks } from '../../../shared/money';

/**
 * bounded context: payments — доменная модель платежа.
 * Сумма хранится в копейках. Поддерживаемые способы оплаты: карта и PayPal.
 */

export type PaymentMethod = 'card' | 'paypal';
export type PaymentStatus = 'pending' | 'succeeded' | 'failed';
export type PaymentId = string;

const METHODS: readonly PaymentMethod[] = ['card', 'paypal'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface PaymentSnapshot {
  id: PaymentId;
  orderId: string;
  amountKopecks: number;
  method: PaymentMethod;
  status: PaymentStatus;
  /** Последние 4 цифры карты — только для способа «card». */
  cardLast4: string | null;
  /** Email аккаунта PayPal — только для способа «paypal». */
  paypalEmail: string | null;
  createdAt: Date;
}

export class Payment {
  private constructor(private readonly props: PaymentSnapshot) {}

  static create(input: {
    id: PaymentId;
    orderId: string;
    amountKopecks: number;
    method: PaymentMethod;
    cardNumber?: string;
    paypalEmail?: string;
  }): Payment {
    const amount = assertKopecks(input.amountKopecks);
    if (amount === 0) {
      throw new DomainError('Сумма платежа должна быть больше нуля');
    }
    if (!METHODS.includes(input.method)) {
      throw new DomainError('Неизвестный способ оплаты');
    }

    let cardLast4: string | null = null;
    let paypalEmail: string | null = null;

    if (input.method === 'card') {
      const digits = String(input.cardNumber ?? '').replace(/\D+/g, '');
      if (digits.length < 12 || digits.length > 19) {
        throw new DomainError('Некорректный номер карты');
      }
      cardLast4 = digits.slice(-4);
    } else {
      const email = String(input.paypalEmail ?? '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) {
        throw new DomainError('Некорректный email аккаунта PayPal');
      }
      paypalEmail = email;
    }

    return new Payment({
      id: input.id,
      orderId: input.orderId,
      amountKopecks: amount,
      method: input.method,
      status: 'pending',
      cardLast4,
      paypalEmail,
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
  get method(): PaymentMethod {
    return this.props.method;
  }
  get status(): PaymentStatus {
    return this.props.status;
  }
  get cardLast4(): string | null {
    return this.props.cardLast4;
  }
  get paypalEmail(): string | null {
    return this.props.paypalEmail;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
}
