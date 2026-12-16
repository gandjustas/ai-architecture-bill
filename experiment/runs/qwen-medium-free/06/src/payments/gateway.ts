import { randomUUID } from 'crypto';
import { ApiError } from '../errors';
import { Currency } from '../types';

export interface ChargeRequest {
  amountKopecks: number;
  currency: Currency;
  cardNumber: string;
}

export interface ChargeResult {
  status: 'succeeded' | 'declined';
  gatewayReference: string;
  cardLast4: string;
}

export function validateCardNumber(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{13,19}$/.test(value)) {
    throw new ApiError(400, 'Номер карты должен содержать от 13 до 19 цифр');
  }
  let sum = 0;
  let double = false;
  for (let i = value.length - 1; i >= 0; i--) {
    let digit = Number(value[i]);
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  if (sum % 10 !== 0) {
    throw new ApiError(400, 'Некорректный номер карты');
  }
  return value;
}

// Заглушка платёжного шлюза: тестовая карта 4000000000000002 всегда отклоняется,
// любой другой валидный номер считается успешно оплаченным.
export async function chargeCard(request: ChargeRequest): Promise<ChargeResult> {
  const declined = request.cardNumber === '4000000000000002';
  return {
    status: declined ? 'declined' : 'succeeded',
    gatewayReference: `stub_${randomUUID()}`,
    cardLast4: request.cardNumber.slice(-4),
  };
}

export interface CardRefundResult {
  status: 'succeeded' | 'failed';
  refundReference: string;
}

// Заглушка: карточный возврат всегда успешен.
export async function refundCard(request: {
  gatewayReference: string;
  amountKopecks: number;
  currency: Currency;
  reason: string;
}): Promise<CardRefundResult> {
  return {
    status: 'succeeded',
    refundReference: `stub_re_${randomUUID()}`,
  };
}
