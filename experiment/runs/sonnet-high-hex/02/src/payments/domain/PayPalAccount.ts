import { ValidationError } from '../../shared/kernel/errors';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Аккаунт плательщика PayPal (идентифицируется по email). */
export class PayPalAccount {
  readonly method = 'paypal' as const;

  private constructor(readonly payerEmail: string) {}

  static create(input: { payerEmail: string }): PayPalAccount {
    const email = input.payerEmail.trim().toLowerCase();
    if (email.length > 254 || !EMAIL_RE.test(email)) throw new ValidationError('PayPal payer email is invalid');
    return new PayPalAccount(email);
  }

  /** Маскированное представление для хранения и показа: j***@example.com */
  get reference(): string {
    const [local = '', domain = ''] = this.payerEmail.split('@');
    return `${local.slice(0, 1)}***@${domain}`;
  }
}
