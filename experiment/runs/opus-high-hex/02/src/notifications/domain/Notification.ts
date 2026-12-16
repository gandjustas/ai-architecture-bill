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

/** 123450 копеек -> "1 234,50 ₽". */
export function formatRubles(kopecks: number): string {
  const rubles = Math.floor(kopecks / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const rest = String(kopecks % 100).padStart(2, '0');
  return `${rubles},${rest} ₽`;
}
