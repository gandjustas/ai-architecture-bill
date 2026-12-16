import { MINOR_UNITS_PER_MAJOR, type Currency } from '../../shared/domain/Currency';
import { requireNonBlank } from '../../shared/domain/Guard';
import { ValidationError } from '../../shared/domain/errors';

export type NotificationChannel = 'email';

/** Сообщение покупателю. Канал пока один — email. */
export class Notification {
  private constructor(
    readonly channel: NotificationChannel,
    readonly recipient: string,
    readonly subject: string,
    readonly body: string,
  ) {}

  static email(params: { to: string; subject: string; body: string }): Notification {
    const recipient = requireNonBlank(params.to, 'recipient', 254);
    if (!recipient.includes('@')) throw new ValidationError('Notification recipient must be an email address');
    return new Notification(
      'email',
      recipient,
      requireNonBlank(params.subject, 'subject', 200),
      requireNonBlank(params.body, 'body', 10_000),
    );
  }
}

const CURRENCY_SYMBOLS: Readonly<Record<Currency, string>> = { RUB: '₽', USD: '$', EUR: '€' };

/** Неразрывный пробел: разделитель разрядов и отступ перед знаком валюты. */
const NBSP = ' ';

/**
 * Сумма для письма по-русски, в валюте заказа:
 * (123450, 'RUB') -> "1 234,50 ₽", (123450, 'USD') -> "1 234,50 $", (5, 'EUR') -> "0,05 €"
 * (пробелы неразрывные).
 */
export function formatMoney(amountMinor: number, currency: Currency): string {
  const units = MINOR_UNITS_PER_MAJOR[currency];
  const digits = String(units).length - 1;
  const major = Math.floor(amountMinor / units)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
  const fraction = digits === 0 ? '' : `,${String(amountMinor % units).padStart(digits, '0')}`;
  return `${major}${fraction}${NBSP}${CURRENCY_SYMBOLS[currency]}`;
}
