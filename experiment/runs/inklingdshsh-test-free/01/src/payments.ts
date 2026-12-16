import { HttpError } from './errors.js';

export interface PaymentInput {
  card_number: string;
}

export interface PaymentResult {
  status: 'captured' | 'declined';
  card_last4: string;
}

/**
 * Заглушка платёжного шлюза.
 * Карта считается валидной, если это 13–19 цифр (пробелы/дефисы отбрасываются).
 * Карта, оканчивающаяся на 0002, всегда отклоняется (для тестов отказа).
 */
export async function processCardPayment(input: PaymentInput): Promise<PaymentResult> {
  const raw = String(input?.card_number ?? '');
  const digits = raw.replace(/[\s-]+/g, '');
  if (!/^\d{13,19}$/.test(digits)) {
    throw new HttpError(400, 'Некорректный номер карты');
  }
  const last4 = digits.slice(-4);
  if (last4 === '0002') {
    throw new HttpError(402, 'Карта отклонена банком');
  }
  return { status: 'captured', card_last4: last4 };
}
