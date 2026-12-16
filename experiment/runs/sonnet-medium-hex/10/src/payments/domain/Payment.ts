import { Currency } from '../../shared/domain/currency';
import { ValidationError } from '../../shared/domain/errors';

/** Данные карты (value object). Полный номер никогда не сохраняется. */
export class Card {
  private constructor(
    public readonly number: string, public readonly expMonth: number,
    public readonly expYear: number, public readonly cvc: string,
  ) {}

  static create(p: { number: string; expMonth: number; expYear: number; cvc: string }, now: Date): Card {
    const number = p.number.replace(/[\s-]/g, '');
    if (!/^\d{13,19}$/.test(number) || !Card.luhn(number)) throw new ValidationError('Некорректный номер карты');
    if (!/^\d{3,4}$/.test(p.cvc)) throw new ValidationError('Некорректный CVC');
    if (!Number.isInteger(p.expMonth) || p.expMonth < 1 || p.expMonth > 12) throw new ValidationError('Некорректный месяц');
    const year = p.expYear < 100 ? 2000 + p.expYear : p.expYear;
    const expiresAfter = new Date(Date.UTC(year, p.expMonth, 1)); // начало месяца после срока
    if (expiresAfter.getTime() <= now.getTime()) throw new ValidationError('Срок действия карты истёк');
    return new Card(number, p.expMonth, year, p.cvc);
  }

  get last4(): string { return this.number.slice(-4); }

  private static luhn(n: string): boolean {
    let sum = 0;
    for (let i = 0; i < n.length; i++) {
      let d = Number(n[n.length - 1 - i]);
      if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
      sum += d;
    }
    return sum % 10 === 0;
  }
}

export type PaymentMethod = 'card' | 'paypal';
export type PaymentStatus = 'succeeded' | 'failed';

export interface PaymentProps {
  id: string; orderId: string; userId: string; amountKopecks: number; currency: Currency;
  /** Регион доставки заказа на момент платежа (для региональных прав поддержки). */
  orderRegion: string;
  method: PaymentMethod; status: PaymentStatus; payerRef: string; transactionId: string | null;
  failureReason: string | null; createdAt: Date;
}

export class Payment {
  private constructor(private readonly props: PaymentProps) {}
  static create(props: PaymentProps): Payment { return new Payment({ ...props }); }
  static restore(props: PaymentProps): Payment { return new Payment({ ...props }); }

  get id() { return this.props.id; }
  get orderId() { return this.props.orderId; }
  get userId() { return this.props.userId; }
  get amountKopecks() { return this.props.amountKopecks; }
  get currency() { return this.props.currency; }
  get orderRegion() { return this.props.orderRegion; }
  get status() { return this.props.status; }
  get method() { return this.props.method; }
  /** Маска карты (последние 4 цифры) или email плательщика PayPal. */
  get payerRef() { return this.props.payerRef; }
  get transactionId() { return this.props.transactionId; }
  get failureReason() { return this.props.failureReason; }
  get createdAt() { return this.props.createdAt; }
}
