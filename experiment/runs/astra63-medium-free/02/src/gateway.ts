import { randomUUID } from 'node:crypto';

export type CardToken = 'card_success' | 'card_declined';

// Локальная заглушка без внешних списаний и хранения реквизитов карты.
export function charge(orderId: string, amountKopecks: number, token: CardToken) {
  if (token === 'card_declined') return null;
  return { paymentId: randomUUID(), orderId, amountKopecks };
}

export function refundCard(paymentId: string, amountKopecks: number) {
  return { refundId: randomUUID(), paymentId, amountKopecks };
}
