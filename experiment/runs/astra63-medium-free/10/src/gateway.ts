import { randomUUID } from 'node:crypto';
import type { Money } from './money.js';

export type CardToken = 'card_success' | 'card_declined';

// Локальная заглушка без внешних списаний и хранения реквизитов карты.
export function charge(orderId: string, money: Money, token: CardToken) {
  if (token === 'card_declined') return null;
  return { paymentId: randomUUID(), orderId, ...money };
}

export function refundCard(paymentId: string, money: Money, reason: string) {
  return { refundId: randomUUID(), paymentId, ...money, reason };
}
