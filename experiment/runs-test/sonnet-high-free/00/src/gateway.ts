import { randomUUID } from 'node:crypto';

export interface CardDetails {
  number: string;
  expMonth: number;
  expYear: number;
  cvc: string;
}

export type ChargeResult =
  | { approved: true; reference: string }
  | { approved: false; reason: string };

export interface PaymentGateway {
  charge(card: CardDetails, amountKopecks: number, orderId: number): Promise<ChargeResult>;
}

export function luhnValid(num: string): boolean {
  let sum = 0;
  let dbl = false;
  for (let i = num.length - 1; i >= 0; i--) {
    let d = num.charCodeAt(i) - 48;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

/**
 * Stub gateway. Approves every card except the test cards:
 *   4000 0000 0000 0002 - declined (card_declined)
 *   4000 0000 0000 9995 - declined (insufficient_funds)
 */
export class StubPaymentGateway implements PaymentGateway {
  async charge(card: CardDetails, _amount: number, _orderId: number): Promise<ChargeResult> {
    if (card.number === '4000000000000002') return { approved: false, reason: 'card_declined' };
    if (card.number === '4000000000009995') {
      return { approved: false, reason: 'insufficient_funds' };
    }
    return { approved: true, reference: `stub_${randomUUID()}` };
  }
}
