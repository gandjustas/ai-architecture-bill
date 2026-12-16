import { randomUUID } from 'node:crypto';

export interface CardDetails {
  number: string;
  expMonth: number;
  expYear: number;
  cvc: string;
  holder?: string;
}

export interface ChargeRequest {
  orderId: number;
  amountKopecks: number;
  card: CardDetails;
}

export type ChargeResult =
  | { status: 'succeeded'; transactionId: string }
  | { status: 'declined'; reason: string };

export interface PaymentGateway {
  charge(req: ChargeRequest): Promise<ChargeResult>;
}

/** Test card numbers understood by the stub gateway. */
export const STUB_CARDS = {
  success: '4242424242424242',
  declined: '4000000000000002',
  insufficientFunds: '4000000000009995',
} as const;

/**
 * Payment gateway stub. Approves every card except the special test numbers
 * above, which are declined with a fixed reason. No network calls are made.
 */
export class StubPaymentGateway implements PaymentGateway {
  async charge(req: ChargeRequest): Promise<ChargeResult> {
    if (req.card.number === STUB_CARDS.declined) {
      return { status: 'declined', reason: 'card_declined' };
    }
    if (req.card.number === STUB_CARDS.insufficientFunds) {
      return { status: 'declined', reason: 'insufficient_funds' };
    }
    return { status: 'succeeded', transactionId: `stub_${randomUUID()}` };
  }
}

export function luhnValid(number: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = number.length - 1; i >= 0; i--) {
    let d = number.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

export function cardExpired(expMonth: number, expYear: number, now = new Date()): boolean {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth() + 1;
  return expYear < y || (expYear === y && expMonth < m);
}
