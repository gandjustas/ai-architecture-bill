import { randomUUID } from 'crypto';

/**
 * Заглушка платёжного шлюза.
 *
 * Тестовые карты:
 *  - номер, оканчивающийся на 0002 — отказ "insufficient_funds";
 *  - номер, оканчивающийся на 0069 — отказ "expired_card";
 *  - любой другой валидный по Луну номер с непросроченным сроком — успех.
 */
export interface CardDetails {
  number: string;
  expMonth: number;
  expYear: number;
  cvc: string;
  holder?: string;
}

export interface ChargeRequest {
  amountKopecks: number;
  currency: 'RUB';
  card: CardDetails;
  description: string;
  idempotencyKey: string;
}

export type ChargeResult =
  | { status: 'succeeded'; transactionId: string }
  | { status: 'declined'; reason: string };

export interface PaymentGateway {
  charge(request: ChargeRequest): Promise<ChargeResult>;
}

export function luhnValid(number: string): boolean {
  if (!/^\d{12,19}$/.test(number)) return false;
  let sum = 0;
  let double = false;
  for (let i = number.length - 1; i >= 0; i--) {
    let digit = number.charCodeAt(i) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

export class StubPaymentGateway implements PaymentGateway {
  private readonly processed = new Map<string, ChargeResult>();

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    const previous = this.processed.get(request.idempotencyKey);
    if (previous) return previous;

    const result = this.decide(request);
    this.processed.set(request.idempotencyKey, result);
    return result;
  }

  private decide({ card, amountKopecks }: ChargeRequest): ChargeResult {
    if (amountKopecks <= 0) return { status: 'declined', reason: 'invalid_amount' };
    if (!luhnValid(card.number)) return { status: 'declined', reason: 'invalid_card_number' };

    const now = new Date();
    const expired =
      card.expYear < now.getFullYear() ||
      (card.expYear === now.getFullYear() && card.expMonth < now.getMonth() + 1);
    if (expired || card.number.endsWith('0069')) return { status: 'declined', reason: 'expired_card' };
    if (card.number.endsWith('0002')) return { status: 'declined', reason: 'insufficient_funds' };

    return { status: 'succeeded', transactionId: `stub_${randomUUID()}` };
  }
}

export const paymentGateway: PaymentGateway = new StubPaymentGateway();
