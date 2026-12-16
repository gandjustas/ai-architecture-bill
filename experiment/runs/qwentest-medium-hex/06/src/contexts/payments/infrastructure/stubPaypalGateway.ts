import { randomUUID } from 'node:crypto';
import { Currency } from '../../../shared/currency';
import { PaypalGateway } from '../application/ports';

const DECLINED_PAYER = 'DECLINED';

/**
 * Stub of the PayPal-style two-step API: createPayment returns an id and an
 * approval URL, executePayment approves unless the payer id is DECLINED.
 */
export class StubPaypalGateway implements PaypalGateway {
  private readonly created = new Map<string, number>();

  async createPayment(input: {
    amountKopecks: number;
    currency: Currency;
    description: string;
  }): Promise<{ paypalPaymentId: string; approvalUrl: string }> {
    const paypalPaymentId = `PAY-${randomUUID()}`;
    this.created.set(paypalPaymentId, input.amountKopecks);
    return {
      paypalPaymentId,
      approvalUrl: `https://stub.paypal.example/approve/${paypalPaymentId}`,
    };
  }

  async executePayment(input: {
    paypalPaymentId: string;
    payerId: string;
  }): Promise<{ state: 'approved' | 'failed' }> {
    const known = this.created.delete(input.paypalPaymentId);
    const approved = known !== undefined && input.payerId !== DECLINED_PAYER;
    return { state: approved ? 'approved' : 'failed' };
  }

  async refundPayment(_input: {
    paypalPaymentId: string;
    amountKopecks: number;
    currency: Currency;
  }): Promise<{ state: 'refunded' | 'failed' }> {
    return { state: 'refunded' };
  }
}
