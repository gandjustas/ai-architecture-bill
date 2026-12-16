import { randomBytes } from 'node:crypto';
import { InvalidCardError, PaymentDeclinedError } from '../../domain/errors';
import {
  CardChargeInput,
  CardChargeOutcome,
  CardGateway,
  CardRefundInput,
  CardRefundOutcome,
} from '../../application/ports/payment-gateway';

/** Test card that the stub always declines (Stripe-style decline number). */
const DECLINED_CARD_NUMBER = '4000000000000002';

/**
 * Adapter: deterministic card gateway stub. No network, no money.
 * Replacing it with a real acquirer adapter does not touch the domain or use
 * cases.
 */
export class FakeCardGateway implements CardGateway {
  async charge(input: CardChargeInput): Promise<CardChargeOutcome> {
    const number = normalizeCardNumber(String(input.card?.number ?? ''));
    if (!/^\d{13,19}$/.test(number)) {
      throw new InvalidCardError('Card number must contain 13-19 digits');
    }
    if (!isValidLuhn(number)) {
      throw new InvalidCardError('Card number failed the Luhn check');
    }
    const cvv = String(input.card?.cvv ?? '').trim();
    if (!/^\d{3,4}$/.test(cvv)) {
      throw new InvalidCardError('CVV must contain 3 or 4 digits');
    }
    const expMonth = input.card.expMonth;
    if (!Number.isInteger(expMonth) || expMonth < 1 || expMonth > 12) {
      throw new InvalidCardError('Expiration month must be between 1 and 12');
    }
    const expYear = normalizeYear(input.card.expYear);
    if (!isNotExpired(expYear, expMonth)) {
      throw new InvalidCardError('Card is expired');
    }
    if (number === DECLINED_CARD_NUMBER) {
      throw new PaymentDeclinedError('card_declined_by_test_gateway');
    }
    return {
      transactionId: `stub_${Date.now().toString(36)}_${randomBytes(6).toString('hex')}`,
      cardLast4: number.slice(-4),
    };
  }

  /** Refunds any transaction previously issued by this stub. */
  async refund(input: CardRefundInput): Promise<CardRefundOutcome> {
    const transactionId = String(input.transactionId ?? '');
    if (!transactionId.startsWith('stub_')) {
      throw new PaymentDeclinedError('unknown_transaction');
    }
    return {
      refundTransactionId: `stubref_${Date.now().toString(36)}_${randomBytes(6).toString('hex')}`,
    };
  }
}

function normalizeCardNumber(raw: string): string {
  return raw.replace(/[\s-]+/g, '');
}

function normalizeYear(raw: number): number {
  return raw < 100 ? 2000 + raw : raw;
}

/** A card is valid through the last day of its expiration month. */
function isNotExpired(year: number, month: number): boolean {
  const lastValidMoment = new Date(Date.UTC(year, month, 0, 23, 59, 59));
  return lastValidMoment.getTime() >= Date.now();
}

function isValidLuhn(number: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = number.length - 1; i >= 0; i--) {
    let digit = number.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) {
      return false;
    }
    if (double) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}
