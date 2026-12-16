import { randomUUID } from 'node:crypto';
import type { CardDetails, PaymentGateway } from './gateway';
import { PayPalApiError, type PayPalClient } from './paypal';

/**
 * Adapters that translate each external payment API into the shop's own vocabulary.
 * The order service only sees these outcomes, never vendor-specific requests or errors.
 */

export type PaymentMethod = 'card' | 'paypal';

export const CURRENCY = 'RUB';

/** One-step result (card) or the result of completing a multi-step payment (PayPal capture). */
export type FinalOutcome =
  | { status: 'succeeded'; transactionId: string; payerEmail?: string }
  | { status: 'declined'; reason: string };

export type RefundOutcome = { status: 'succeeded'; refundId: string } | { status: 'failed'; reason: string };

/** What a provider needs to give money back for a payment it took. */
export interface RefundRequest {
  /** The provider's id of the successful payment (card transaction / PayPal capture). */
  transactionId: string;
  amountKopecks: number;
  /** Stable per refunded payment, so a retried refund cannot pay out twice. */
  idempotencyKey: string;
}

/** Every payment method must be able to return money through the same provider. */
export interface RefundingProvider {
  refund(req: RefundRequest): Promise<RefundOutcome>;
}

export class CardPaymentProvider implements RefundingProvider {
  constructor(private readonly gateway: PaymentGateway) {}

  async charge(orderId: number, amountKopecks: number, card: CardDetails): Promise<FinalOutcome> {
    const r = await this.gateway.charge({ orderId, amountKopecks, card });
    return r.status === 'succeeded'
      ? { status: 'succeeded', transactionId: r.transactionId }
      : { status: 'declined', reason: r.reason };
  }

  async refund(req: RefundRequest): Promise<RefundOutcome> {
    const r = await guard('Card refund', () => this.gateway.refund(req));
    return r.status === 'succeeded' ? { status: 'succeeded', refundId: r.refundId } : { status: 'failed', reason: r.reason };
  }
}

export interface PayPalCheckout {
  providerOrderId: string;
  approveUrl: string;
}

export type PayPalCaptureOutcome = FinalOutcome | { status: 'not_approved' };

/** The payment provider failed or answered with something the shop cannot trust. */
export class PaymentProviderError extends Error {}

async function guard<T>(what: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof PaymentProviderError) throw err;
    throw new PaymentProviderError(`${what}: ${(err as Error).message}`);
  }
}

export function kopecksToDecimal(kopecks: number): string {
  const rub = Math.floor(kopecks / 100);
  const kop = kopecks % 100;
  return `${rub}.${kop.toString().padStart(2, '0')}`;
}

export class PayPalPaymentProvider implements RefundingProvider {
  constructor(private readonly client: PayPalClient) {}

  async createCheckout(
    orderId: number,
    amountKopecks: number,
    urls: { returnUrl?: string; cancelUrl?: string },
  ): Promise<PayPalCheckout> {
    const order = await guard('PayPal create order', () => this.client.createOrder(
      {
        intent: 'CAPTURE',
        purchase_units: [
          {
            reference_id: `order-${orderId}`,
            amount: { currency_code: CURRENCY, value: kopecksToDecimal(amountKopecks) },
          },
        ],
        application_context: { return_url: urls.returnUrl, cancel_url: urls.cancelUrl },
      },
      randomUUID(),
    ));
    const approve = order.links.find((l) => l.rel === 'approve');
    if (!approve) throw new PaymentProviderError('PayPal order has no approve link');
    return { providerOrderId: order.id, approveUrl: approve.href };
  }

  /**
   * Captures an approved PayPal order. `requestKey` makes retries idempotent on PayPal's
   * side. The captured amount is checked against what the shop expects.
   */
  async capture(providerOrderId: string, expectedKopecks: number, requestKey: string): Promise<PayPalCaptureOutcome> {
    try {
      const cap = await this.client.captureOrder(providerOrderId, requestKey);
      if (cap.status !== 'COMPLETED') {
        return { status: 'declined', reason: 'capture_declined' };
      }
      if (cap.amount.currency_code !== CURRENCY || cap.amount.value !== kopecksToDecimal(expectedKopecks)) {
        throw new PaymentProviderError(
          `PayPal captured ${cap.amount.value} ${cap.amount.currency_code}, expected ${kopecksToDecimal(expectedKopecks)} ${CURRENCY}`,
        );
      }
      return { status: 'succeeded', transactionId: cap.id, payerEmail: cap.payer?.email_address };
    } catch (err) {
      if (err instanceof PayPalApiError) {
        if (err.issue === 'ORDER_NOT_APPROVED') return { status: 'not_approved' };
        if (err.issue === 'INSTRUMENT_DECLINED') return { status: 'declined', reason: 'instrument_declined' };
      }
      throw err instanceof PaymentProviderError ? err : new PaymentProviderError(`PayPal capture: ${(err as Error).message}`);
    }
  }

  async refund(req: RefundRequest): Promise<RefundOutcome> {
    try {
      const r = await this.client.refundCapture(
        req.transactionId,
        { amount: { currency_code: CURRENCY, value: kopecksToDecimal(req.amountKopecks) } },
        req.idempotencyKey,
      );
      if (r.status === 'COMPLETED' || r.status === 'PENDING') {
        // PENDING: PayPal accepted the refund and will settle it; for the shop it is done.
        return { status: 'succeeded', refundId: r.id };
      }
      return { status: 'failed', reason: `paypal_refund_${r.status.toLowerCase()}` };
    } catch (err) {
      if (err instanceof PayPalApiError && err.httpStatus === 422) {
        return { status: 'failed', reason: err.issue.toLowerCase() };
      }
      throw new PaymentProviderError(`PayPal refund: ${(err as Error).message}`);
    }
  }

  /** Best effort: tells PayPal the checkout will not be captured. */
  async abandon(providerOrderId: string): Promise<void> {
    try {
      await this.client.voidOrder(providerOrderId);
    } catch {
      // An uncaptured PayPal order expires on its own; nothing else to do.
    }
  }
}

/** Keyed by payment method, so a refund goes through the provider that took the money. */
export interface PaymentProviders {
  card: CardPaymentProvider;
  paypal: PayPalPaymentProvider;
}
