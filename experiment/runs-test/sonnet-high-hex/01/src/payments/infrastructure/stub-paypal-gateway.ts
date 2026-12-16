import { randomUUID } from 'node:crypto';
import { PayPalCapture, PayPalGateway, PayPalOrder } from '../application/ports';

/** Shapes of the (stubbed) PayPal REST API: decimal-string amounts and status strings. */
interface PayPalCreateOrderResponse {
  id: string;
  status: 'CREATED';
}
interface PayPalCaptureResponse {
  id: string;
  status: 'COMPLETED' | 'INSTRUMENT_DECLINED';
}

/** Payer accounts whose local part starts with this prefix are declined by the stub. */
export const DECLINED_PAYPAL_PREFIX = 'declined';

/**
 * PayPal stub. Speaks PayPal's own vocabulary internally ("purchase_units", "COMPLETED", ...)
 * and translates it to the payments context's PayPalGateway port.
 */
export class StubPayPalGateway implements PayPalGateway {
  private readonly orders = new Map<string, { value: string; currency: string; reference: string }>();

  async createOrder(request: { amountKopecks: number; reference: string }): Promise<PayPalOrder> {
    const response = this.apiCreateOrder({
      intent: 'CAPTURE',
      purchase_units: [
        {
          reference_id: request.reference,
          amount: { currency_code: 'RUB', value: (request.amountKopecks / 100).toFixed(2) },
        },
      ],
    });
    return { paypalOrderId: response.id };
  }

  async capture(request: { paypalOrderId: string; payerEmail: string }): Promise<PayPalCapture> {
    const response = this.apiCaptureOrder(request.paypalOrderId, request.payerEmail);
    return response.status === 'COMPLETED'
      ? { completed: true }
      : { completed: false, declineReason: 'instrument_declined' };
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
    const declined = !order || payerEmail.startsWith(DECLINED_PAYPAL_PREFIX);
    return { id: orderId, status: declined ? 'INSTRUMENT_DECLINED' : 'COMPLETED' };
  }
}
