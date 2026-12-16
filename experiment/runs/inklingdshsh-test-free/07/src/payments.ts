import crypto from 'node:crypto';
import { HttpError } from './errors.js';
import { SUPPORTED_CURRENCIES } from './currencies.js';

export interface PaymentInput {
  card_number: string;
  currency_code?: string;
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
  if (input?.currency_code !== undefined && !SUPPORTED_CURRENCIES.includes(input.currency_code as any)) {
    throw new HttpError(400, 'Неподдерживаемая валюта оплаты');
  }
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

export interface CardRefundInput {
  amount_kopecks: number;
  card_last4: string | null;
  currency_code?: string;
}

export interface CardRefundResult {
  status: 'refunded';
  provider_refund_id: string;
}

/**
 * Заглушка возврата через карточный шлюз (тот же провайдер, что и оплата).
 * Всегда успешна для положительной суммы.
 */
export async function processCardRefund(input: CardRefundInput): Promise<CardRefundResult> {
  const amount = Number(input?.amount_kopecks);
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new HttpError(400, 'Сумма возврата должна быть положительным целым числом');
  }
  if (input?.currency_code !== undefined && !SUPPORTED_CURRENCIES.includes(input.currency_code as any)) {
    throw new HttpError(400, 'Неподдерживаемая валюта возврата');
  }
  void input?.card_last4;
  return { status: 'refunded', provider_refund_id: `REF-${crypto.randomUUID()}` };
}
