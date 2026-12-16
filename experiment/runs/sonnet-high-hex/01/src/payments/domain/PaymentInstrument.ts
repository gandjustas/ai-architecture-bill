import { ValidationError } from '../../shared/kernel/errors';
import { CardDetails, CardInput } from './CardDetails';
import { PayPalAccount } from './PayPalAccount';

export type PaymentMethod = 'card' | 'paypal';

/** Способ оплаты, выбранный покупателем, вместе с его данными. */
export type PaymentMethodInput =
  | { method: 'card'; card: CardInput }
  | { method: 'paypal'; paypal: { payerEmail: string } };

/** Проверенные данные для оплаты. Различаются по полю method; reference - безопасная для хранения подпись. */
export type PaymentInstrument = CardDetails | PayPalAccount;

export function createInstrument(input: PaymentMethodInput, now: Date): PaymentInstrument {
  switch (input.method) {
    case 'card':
      return CardDetails.create(input.card, now);
    case 'paypal':
      return PayPalAccount.create(input.paypal);
    default:
      throw new ValidationError('unsupported payment method');
  }
}
