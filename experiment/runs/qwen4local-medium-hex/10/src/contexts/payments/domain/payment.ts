import { DomainError } from '../../../shared/errors';
import { assertKopecks } from '../../../shared/money';
import { Currency, assertCurrency } from '../../../shared/currency';
import { Region } from '../../../shared/region';

/**
 * bounded context: payments — доменная модель платежа.
 * Сумма хранится в копейках. Поддерживаемые способы оплаты: карта и PayPal.
 */

export type PaymentMethod = 'card' | 'paypal';
export type PaymentStatus = 'pending' | 'succeeded' | 'failed' | 'refunded';
export type PaymentId = string;

const METHODS: readonly PaymentMethod[] = ['card', 'paypal'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface PaymentSnapshot {
  id: PaymentId;
  orderId: string;
  amountKopecks: number;
  /** Валюта платежа — совпадает с валютой заказа. */
  currency: Currency;
  /** Регион доставки заказа — платёж наследует его (фильтрация видимости для поддержки). */
  region: Region;
  method: PaymentMethod;
  status: PaymentStatus;
  /** Последние 4 цифры карты — только для способа «card». */
  cardLast4: string | null;
  /** Email аккаунта PayPal — только для способа «paypal». */
  paypalEmail: string | null;
  /** Идентификатор операции во внешней системе провайдера (нужен для возврата). */
  externalId: string | null;
  /** Уже возвращённая часть суммы платежа (в копейках). */
  refundedKopecks: number;
  createdAt: Date;
}

export class Payment {
  private constructor(private readonly props: PaymentSnapshot) {}

  static create(input: {
    id: PaymentId;
    orderId: string;
    amountKopecks: number;
    currency: Currency;
    region: Region;
    method: PaymentMethod;
    cardNumber?: string;
    paypalEmail?: string;
  }): Payment {
    const amount = assertKopecks(input.amountKopecks);
    if (amount === 0) {
      throw new DomainError('Сумма платежа должна быть больше нуля');
    }
    const currency = assertCurrency(input.currency);
    if (!String(input.region ?? '').trim()) {
      throw new DomainError('Не указан регион платежа');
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
      currency,
      region: String(input.region).trim().toLowerCase(),
      method: input.method,
      status: 'pending',
      cardLast4,
      paypalEmail,
      externalId: null,
      refundedKopecks: 0,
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

  /**
   * Частичный или полный возврат средств по succeeded-платёжу.
   * Когда возвращена вся сумма, платёж переходит в статус 'refunded'.
   */
  refund(partKopecks: number): void {
    if (this.props.status !== 'succeeded') {
      throw new DomainError('Возврат возможен только по успешному платежу');
    }
    if (!Number.isInteger(partKopecks) || partKopecks <= 0) {
      throw new DomainError('Сумма возврата должна быть положительным целым числом копеек');
    }
    const available = this.props.amountKopecks - this.props.refundedKopecks;
    if (partKopecks > available) {
      throw new DomainError('Сумма возврата превышает остаток платежа');
    }
    this.props.refundedKopecks += partKopecks;
    if (this.props.refundedKopecks === this.props.amountKopecks) {
      this.props.status = 'refunded';
    }
  }

  /** Остаток суммы, доступный к возврату по этому платежу. */
  get refundableKopecks(): number {
    return this.props.amountKopecks - this.props.refundedKopecks;
  }

  /** Проставляет идентификатор операции у провайдера после успешного платежа. */
  attachExternalId(externalId: string): void {
    this.props.externalId = externalId;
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
  get currency(): Currency {
    return this.props.currency;
  }
  get region(): Region {
    return this.props.region;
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
  get externalId(): string | null {
    return this.props.externalId;
  }
  get refundedKopecks(): number {
    return this.props.refundedKopecks;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
}
