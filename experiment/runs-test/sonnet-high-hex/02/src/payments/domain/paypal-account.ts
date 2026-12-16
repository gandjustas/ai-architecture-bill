import { validationError } from '../../shared/kernel/errors';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The buyer's PayPal account, identified by its e-mail address. */
export class PayPalAccount {
  private constructor(readonly email: string) {}

  static create(input: unknown): PayPalAccount {
    if (typeof input !== 'string') {
      throw validationError('invalid_paypal_account', 'paypal email is required');
    }
    const email = input.trim().toLowerCase();
    if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
      throw validationError('invalid_paypal_account', 'paypal email is not a valid address');
    }
    return new PayPalAccount(email);
  }
}
