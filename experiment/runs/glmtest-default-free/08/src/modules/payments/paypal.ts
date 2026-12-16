import { randomUUID } from 'crypto';

/**
 * PayPal gateway stub.
 *
 * Unlike the card gateway (a single synchronous `charge` call with card
 * details), PayPal uses a two-phase approval flow:
 *
 *   1. `createPayment` — the shop creates a payment session and receives an
 *      approval URL with an approval token. The buyer must "visit" that URL
 *      (i.e. approve the payment in their PayPal account).
 *   2. `capturePayment` — after the buyer has approved, the shop captures
 *      the money for the approved session. Only an approved, not-yet-used
 *      session can be captured.
 *
 * There is no real network call: results are computed deterministically so
 * that both outcomes can be tested:
 *   - capturing with a PayPal account whose email domain is `decline.test`
 *     is declined with `insufficient_funds`;
 *   - any other account succeeds.
 *
 * Successful captures are kept in an in-memory registry (standing in for
 * PayPal's own transaction store) so refunds can be validated:
 *   - refunds of captures made from an account in the domain `@locked.test`
 *     are declined with `refund_not_allowed`;
 *   - unknown capture ids and amounts larger than the original capture are
 *     declined as well.
 */
export interface PayPalSession {
  /** Gateway payment session id (PAY-...). */
  id: string;
  /** Approval token embedded in the approval URL (EC-...). */
  approvalToken: string;
  /** URL the buyer would open in a browser to approve the payment. */
  approvalUrl: string;
}

export interface PayPalCaptureInput {
  paymentId: string;
  approvalToken: string;
  /** Email of the PayPal account the buyer approved the payment with. */
  accountEmail: string;
  /** Amount to capture in minor currency units. */
  amountKopecks: number;
  /** Currency of the capture (must match the session's order currency). */
  currency: string;
}

export interface PayPalCaptureResult {
  status: 'succeeded' | 'declined';
  transactionId?: string;
  failureReason?: string;
}

export interface PayPalRefundResult {
  status: 'succeeded' | 'declined';
  refundId?: string;
  failureReason?: string;
}

interface RegisteredCapture {
  accountEmail: string;
  amount: number;
  currency: string;
}

const captures = new Map<string, RegisteredCapture>();

/** Stands in for a real PayPal SDK client. */
export const paypalGateway = {
  createPayment(input: {
    orderId: number;
    amountKopecks: number;
    currency: string;
    description: string;
  }): PayPalSession {
    if (input.amountKopecks <= 0) {
      throw new Error('PayPal payment amount must be positive');
    }
    const id = `PAY-${randomUUID()}`;
    const approvalToken = `EC-${randomUUID()}`;
    const approvalUrl = `https://paypal.sandbox.example.com/checkoutnow?token=${approvalToken}&paymentId=${id}&orderId=${input.orderId}&currency=${input.currency}`;
    return { id, approvalToken, approvalUrl };
  },

  capturePayment(input: PayPalCaptureInput): PayPalCaptureResult {
    const email = input.accountEmail.trim().toLowerCase();
    if (email.endsWith('@decline.test')) {
      return { status: 'declined', failureReason: 'insufficient_funds' };
    }
    const transactionId = `CAPTURE-${randomUUID()}`;
    captures.set(transactionId, {
      accountEmail: email,
      amount: input.amountKopecks,
      currency: input.currency,
    });
    return { status: 'succeeded', transactionId };
  },

  /** Refunds (part of) a previous successful capture, in the same currency. */
  refund(captureId: string, amount: number, currency: string): PayPalRefundResult {
    const capture = captures.get(captureId);
    if (!capture) {
      return { status: 'declined', failureReason: 'unknown_transaction' };
    }
    if (currency !== capture.currency) {
      return { status: 'declined', failureReason: 'currency_mismatch' };
    }
    if (amount > capture.amount) {
      return { status: 'declined', failureReason: 'amount_too_large' };
    }
    if (capture.accountEmail.endsWith('@locked.test')) {
      return { status: 'declined', failureReason: 'refund_not_allowed' };
    }
    return { status: 'succeeded', refundId: `REFUND-${randomUUID()}` };
  },
};
