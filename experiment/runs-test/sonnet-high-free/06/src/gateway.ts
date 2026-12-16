import { randomUUID } from 'node:crypto';
import { CURRENCIES, minorToDecimal } from './currency.js';
import type { Currency } from './currency.js';

export interface CardDetails {
  number: string;
  expMonth: number;
  expYear: number;
  cvc: string;
}

export type ChargeResult =
  | { approved: true; reference: string }
  | { approved: false; reason: string };

export type RefundResult =
  | { approved: true; reference: string }
  | { approved: false; reason: string };

export interface PaymentGateway {
  charge(
    card: CardDetails,
    amountMinor: number,
    orderId: number,
    currency: Currency,
  ): Promise<ChargeResult>;
  /** Returns money for an earlier successful charge (identified by the charge reference). */
  refund(
    chargeReference: string,
    amountMinor: number,
    orderId: number,
    currency: Currency,
    reason: string,
  ): Promise<RefundResult>;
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
  async charge(
    card: CardDetails,
    _amount: number,
    _orderId: number,
    currency: Currency,
  ): Promise<ChargeResult> {
    if (!CURRENCIES.includes(currency)) return { approved: false, reason: 'unsupported_currency' };
    if (card.number === '4000000000000002') return { approved: false, reason: 'card_declined' };
    if (card.number === '4000000000009995') {
      return { approved: false, reason: 'insufficient_funds' };
    }
    return { approved: true, reference: `stub_${randomUUID()}` };
  }

  async refund(
    _chargeReference: string,
    _amount: number,
    _orderId: number,
    _currency: Currency,
    _reason: string,
  ): Promise<RefundResult> {
    return { approved: true, reference: `stub_refund_${randomUUID()}` };
  }
}

// ---------------------------------------------------------------------------
// PayPal (stub). The API deliberately differs from the card gateway: it is a
// two-step "create order -> capture" flow with decimal-string amounts and its
// own status vocabulary.
// ---------------------------------------------------------------------------

export interface PayPalOrder {
  id: string;
  status: 'CREATED';
}

export interface PayPalCapture {
  id: string;
  status: 'COMPLETED' | 'DECLINED';
  statusDetails?: string;
}

export interface PayPalClient {
  /** amount.value is a decimal string such as "199.90". */
  createOrder(req: {
    referenceId: string;
    amount: { currencyCode: string; value: string };
  }): Promise<PayPalOrder>;
  /** Captures the approved order for the given payer account. */
  captureOrder(paypalOrderId: string, payer: { email: string }): Promise<PayPalCapture>;
  /** PayPal refunds are issued against the capture id, not the order id. */
  refundCapture(
    captureId: string,
    req: {
      amount: { currencyCode: string; value: string };
      invoiceId: string;
      /** Shown to the payer, at most 255 characters. */
      noteToPayer: string;
    },
  ): Promise<PayPalRefund>;
}

export interface PayPalRefund {
  id: string;
  status: 'COMPLETED' | 'FAILED';
  statusDetails?: string;
}

export const kopecksToDecimal = minorToDecimal;

/**
 * Stub PayPal. Captures succeed for every payer except:
 *   declined@paypal.test - DECLINED (INSTRUMENT_DECLINED)
 *   nofunds@paypal.test  - DECLINED (PAYER_CANNOT_PAY)
 */
export class StubPayPalClient implements PayPalClient {
  async createOrder(): Promise<PayPalOrder> {
    return { id: `PP-${randomUUID()}`, status: 'CREATED' };
  }

  async captureOrder(_paypalOrderId: string, payer: { email: string }): Promise<PayPalCapture> {
    const email = payer.email.toLowerCase();
    if (email === 'declined@paypal.test') {
      return { id: `CAP-${randomUUID()}`, status: 'DECLINED', statusDetails: 'INSTRUMENT_DECLINED' };
    }
    if (email === 'nofunds@paypal.test') {
      return { id: `CAP-${randomUUID()}`, status: 'DECLINED', statusDetails: 'PAYER_CANNOT_PAY' };
    }
    return { id: `CAP-${randomUUID()}`, status: 'COMPLETED' };
  }

  async refundCapture(): Promise<PayPalRefund> {
    return { id: `REF-${randomUUID()}`, status: 'COMPLETED' };
  }
}
