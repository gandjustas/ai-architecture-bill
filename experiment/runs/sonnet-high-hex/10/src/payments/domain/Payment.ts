import { ConflictError } from '../../shared/kernel/errors';
import { assertKopecks } from '../../shared/kernel/guards';
import { Currency, parseCurrency } from '../../shared/kernel/money';
import { Region } from '../../shared/kernel/region';
import { PaymentMethod } from './PaymentInstrument';

export type PaymentStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'REFUNDED';

export interface PaymentProps {
  id: string;
  orderId: string;
  customerId: string;
  /**
   * Регион заказа, по которому проведён платёж (снимок на момент платежа; регион заказа не меняется).
   * По нему поддержка и администратор видят платежи только по заказам своего региона.
   */
  region: Region;
  /** Сумма в минимальных единицах валюты (копейки, центы). */
  amountKopecks: number;
  /** Валюта заказа: платёж и возврат проводятся в ней. */
  currency: Currency;
  method: PaymentMethod;
  /** Маскированная подпись плательщика: последние цифры карты или email PayPal. */
  payerReference: string;
  status: PaymentStatus;
  /** Сколько уже возвращено покупателю по этому платежу (возвраты бывают частичными: за часть позиций заказа). */
  refundedKopecks: number;
  transactionId: string | null;
  failureReason: string | null;
  createdAt: Date;
  completedAt: Date | null;
}

export class Payment {
  private constructor(private props: PaymentProps) {}

  static initiate(input: {
    id: string;
    orderId: string;
    customerId: string;
    region: Region;
    amountKopecks: number;
    currency: Currency;
    method: PaymentMethod;
    payerReference: string;
    createdAt: Date;
  }): Payment {
    assertKopecks(input.amountKopecks, 'amountKopecks');
    parseCurrency(input.currency);
    return new Payment({
      ...input,
      status: 'PENDING',
      refundedKopecks: 0,
      transactionId: null,
      failureReason: null,
      completedAt: null,
    });
  }

  static restore(props: PaymentProps): Payment {
    return new Payment(props);
  }

  get id(): string {
    return this.props.id;
  }
  get orderId(): string {
    return this.props.orderId;
  }
  get customerId(): string {
    return this.props.customerId;
  }
  get region(): Region {
    return this.props.region;
  }
  get amountKopecks(): number {
    return this.props.amountKopecks;
  }
  get currency(): Currency {
    return this.props.currency;
  }
  get method(): PaymentMethod {
    return this.props.method;
  }
  get payerReference(): string {
    return this.props.payerReference;
  }
  get status(): PaymentStatus {
    return this.props.status;
  }
  get transactionId(): string | null {
    return this.props.transactionId;
  }
  get failureReason(): string | null {
    return this.props.failureReason;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
  get completedAt(): Date | null {
    return this.props.completedAt;
  }

  succeed(transactionId: string, at: Date): void {
    this.requirePending();
    this.props = { ...this.props, status: 'SUCCEEDED', transactionId, completedAt: at };
  }

  fail(reason: string, at: Date): void {
    this.requirePending();
    this.props = { ...this.props, status: 'FAILED', failureReason: reason, completedAt: at };
  }

  get refundedKopecks(): number {
    return this.props.refundedKopecks;
  }

  /** Сколько по этому платежу ещё можно вернуть: сумма платежа минус уже возвращённое (0, если платёж не успешен). */
  get refundableKopecks(): number {
    return this.props.status === 'SUCCEEDED' ? this.props.amountKopecks - this.props.refundedKopecks : 0;
  }

  /**
   * Покупателю возвращена часть платежа (или весь остаток). Возвращать можно только успешный платёж и не больше,
   * чем осталось; когда возвращено всё, платёж становится REFUNDED.
   */
  applyRefund(amountKopecks: number): void {
    if (this.props.status !== 'SUCCEEDED') {
      throw new ConflictError(`Only a succeeded payment can be refunded (status ${this.props.status})`, 'INVALID_PAYMENT_STATE');
    }
    assertKopecks(amountKopecks, 'refund amount');
    if (amountKopecks <= 0 || amountKopecks > this.refundableKopecks) {
      throw new ConflictError(
        `Refund of ${amountKopecks} exceeds the refundable amount ${this.refundableKopecks} of the payment`,
        'REFUND_EXCEEDS_PAYMENT',
      );
    }
    const refunded = this.props.refundedKopecks + amountKopecks;
    this.props = { ...this.props, refundedKopecks: refunded, status: refunded === this.props.amountKopecks ? 'REFUNDED' : 'SUCCEEDED' };
  }

  private requirePending(): void {
    if (this.props.status !== 'PENDING') {
      throw new ConflictError(`Payment is already ${this.props.status}`, 'INVALID_PAYMENT_STATE');
    }
  }
}
