import { randomUUID } from 'node:crypto';
import { Currency } from '../../shared/kernel/money';
import {
  PayPalCapture,
  PayPalGateway,
  PayPalOrder,
  ProviderRefundResult,
} from '../application/ports';

/** Shapes of the (stubbed) PayPal REST API: decimal-string amounts and status strings. */
interface PayPalCreateOrderResponse {
  id: string;
  status: 'CREATED';
}
interface PayPalCaptureResponse {
  id: string;
  status: 'COMPLETED' | 'INSTRUMENT_DECLINED';
  capture_id?: string;
}
interface PayPalRefundResponse {
  id: string;
  status: 'COMPLETED' | 'FAILED';
}

/** Payer accounts whose local part starts with this prefix are declined by the stub. */
export const DECLINED_PAYPAL_PREFIX = 'declined';

/**
 * PayPal stub. Speaks PayPal's own vocabulary internally ("purchase_units", "COMPLETED", ...)
 * and translates it to the payments context's PayPalGateway port.
 */
export class StubPayPalGateway implements PayPalGateway {
  private readonly orders = new Map<string, { value: string; currency: string; reference: string }>();

  async createOrder(request: {
    amountKopecks: number;
    currency: Currency;
    reference: string;
  }): Promise<PayPalOrder> {
    const response = this.apiCreateOrder({
      intent: 'CAPTURE',
      purchase_units: [
        {
          reference_id: request.reference,
          amount: { currency_code: request.currency, value: toDecimal(request.amountKopecks) },
        },
      ],
    });
    return { paypalOrderId: response.id };
  }

  async capture(request: { paypalOrderId: string; payerEmail: string }): Promise<PayPalCapture> {
    const response = this.apiCaptureOrder(request.paypalOrderId, request.payerEmail);
    return response.status === 'COMPLETED'
      ? { completed: true, captureId: response.capture_id }
      : { completed: false, declineReason: 'instrument_declined' };
  }

  async refundCapture(request: {
    captureId: string;
    amountKopecks: number;
    currency: Currency;
    reason: string;
  }): Promise<ProviderRefundResult> {
    const response = this.apiRefundCapture(request.captureId, {
      amount: { currency_code: request.currency, value: toDecimal(request.amountKopecks) },
      note_to_payer: request.reason,
    });
    return response.status === 'COMPLETED'
      ? { succeeded: true, externalReference: response.id }
      : { succeeded: false, failureReason: 'paypal_refund_failed' };
  }

  // ---- fake PayPal REST API ----

  private apiCreateOrder(body: {
    intent: 'CAPTURE';
    purchase_units: { reference_id: string; amount: { currency_code: string; value: string } }[];
  }): PayPalCreateOrderResponse {
    const unit = body.purchase_units[0];
    const id = `PAYPAL-${randomUUID()}`;
    this.orders.set(id, {
      value: unit.amount.value,
      currency: unit.amount.currency_code,
      reference: unit.reference_id,
    });
    return { id, status: 'CREATED' };
  }

  private apiCaptureOrder(orderId: string, payerEmail: string): PayPalCaptureResponse {
    const order = this.orders.get(orderId);
    this.orders.delete(orderId);
    if (!order || payerEmail.startsWith(DECLINED_PAYPAL_PREFIX)) {
      return { id: orderId, status: 'INSTRUMENT_DECLINED' };
    }
    // the capture id carries the currency it was captured in (the stub keeps no state)
    return {
      id: orderId,
      status: 'COMPLETED',
      capture_id: `PAYPAL-CAPTURE-${order.currency}-${randomUUID()}`,
    };
  }

  /** POST /v2/payments/captures/{capture_id}/refund; PayPal refunds only in the currency of the capture. */
  private apiRefundCapture(
    captureId: string,
    body: { amount: { currency_code: string; value: string }; note_to_payer: string },
  ): PayPalRefundResponse {
    return captureId.startsWith(`PAYPAL-CAPTURE-${body.amount.currency_code}-`)
      ? { id: `PAYPAL-REFUND-${randomUUID()}`, status: 'COMPLETED' }
      : { id: captureId, status: 'FAILED' };
  }
}

const toDecimal = (kopecks: number) => (kopecks / 100).toFixed(2);
