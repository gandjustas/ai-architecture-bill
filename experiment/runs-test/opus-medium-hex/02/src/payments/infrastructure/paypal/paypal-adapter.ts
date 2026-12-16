import { ChargeResult, PayPalPort, RefundResult } from '../../application/ports';
import { FakePayPalClient, PayPalApiError } from './fake-paypal-client';

const kopecksToDecimal = (kopecks: number) => `${Math.floor(kopecks / 100)}.${String(kopecks % 100).padStart(2, '0')}`;

/** Translates the PayPal Orders API into the payments context's PayPalPort. */
export class PayPalAdapter implements PayPalPort {
  constructor(
    private readonly client: Pick<FakePayPalClient, 'createOrder' | 'captureOrder' | 'refundCapture'>,
    private readonly currency = 'RUB',
  ) {}

  async createCheckout(params: { amountKopecks: number; reference: string; payerEmail?: string }) {
    const order = await this.client.createOrder({
      intent: 'CAPTURE',
      purchase_units: [
        { reference_id: params.reference, amount: { currency_code: this.currency, value: kopecksToDecimal(params.amountKopecks) } },
      ],
      payer: params.payerEmail ? { email_address: params.payerEmail } : undefined,
    });
    const approve = order.links.find((l) => l.rel === 'approve');
    if (!approve) throw new Error('PayPal did not return an approval link');
    return { providerReference: order.id, approvalUrl: approve.href };
  }

  async capture(providerReference: string): Promise<ChargeResult> {
    try {
      const captured = await this.client.captureOrder(providerReference);
      const capture = captured.purchase_units[0]?.payments.captures[0];
      if (!capture || capture.status !== 'COMPLETED') return { approved: false, reason: 'PayPal capture not completed' };
      return { approved: true, transactionId: capture.id };
    } catch (err) {
      if (err instanceof PayPalApiError && err.httpStatus === 422) {
        return { approved: false, reason: `PayPal: ${err.issue}` };
      }
      throw err;
    }
  }

  async refund(transactionId: string, amountKopecks: number, reference: string): Promise<RefundResult> {
    try {
      const refund = await this.client.refundCapture(transactionId, {
        amount: { currency_code: this.currency, value: kopecksToDecimal(amountKopecks) },
        invoice_id: reference,
      });
      if (refund.status !== 'COMPLETED') return { approved: false, reason: `PayPal refund ${refund.status}` };
      return { approved: true, refundId: refund.id };
    } catch (err) {
      if (err instanceof PayPalApiError && (err.httpStatus === 422 || err.httpStatus === 404)) {
        return { approved: false, reason: `PayPal: ${err.issue}` };
      }
      throw err;
    }
  }
}
