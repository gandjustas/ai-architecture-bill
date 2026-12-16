import { randomUUID } from 'node:crypto';
import type { PayPalGateway } from '../../contexts/payments/ports/paypalGateway.js';
import type { Currency } from '../../shared/currency.js';

/** Stub PayPal gateway: always succeeds for positive amounts. Mimics PayPal's
 *  two-step order flow (create the order, then capture it). An alternative
 *  failing implementation can be injected in tests. */
export class StubPayPalGateway implements PayPalGateway {
  async createOrder(input: { amountKopecks: number; currency: Currency }): Promise<{
    success: boolean;
    orderId?: string;
    failureReason?: string;
  }> {
    if (!Number.isInteger(input.amountKopecks) || input.amountKopecks <= 0) {
      return { success: false, failureReason: 'invalid amount' };
    }
    return { success: true, orderId: `PAYPAL-${randomUUID()}` };
  }

  async captureOrder(orderId: string): Promise<{
    success: boolean;
    captureId?: string;
    failureReason?: string;
  }> {
    if (typeof orderId !== 'string' || !orderId.startsWith('PAYPAL-')) {
      return { success: false, failureReason: 'unknown paypal order' };
    }
    return { success: true, captureId: `PAYPAL-CAPTURE-${randomUUID()}` };
  }

  async refundCapture(input: { captureId: string; amountKopecks?: number; currency?: Currency }): Promise<{
    success: boolean;
    refundId?: string;
    failureReason?: string;
  }> {
    if (typeof input.captureId !== 'string' || !input.captureId.startsWith('PAYPAL-CAPTURE-')) {
      return { success: false, failureReason: 'unknown paypal capture' };
    }
    if (input.amountKopecks !== undefined && (!Number.isInteger(input.amountKopecks) || input.amountKopecks <= 0)) {
      return { success: false, failureReason: 'invalid amount' };
    }
    return { success: true, refundId: `PAYPAL-REFUND-${randomUUID()}` };
  }
}
