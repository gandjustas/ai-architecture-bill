import { randomBytes } from 'node:crypto';
import { PaymentDeclinedError } from '../../domain/errors';
import {
  PaypalApproval,
  PaypalApprovalInput,
  PaypalCaptureOutcome,
  PaypalGateway,
} from '../../application/ports/payment-gateway';

/**
 * Adapter: PayPal API stub. Unlike the card gateway, PayPal is a
 * redirect-based approval flow with its own API:
 *   1. createApproval() — creates an approval session (approvalId + URL);
 *   2. capturePayment() — executes the payment after the buyer approved.
 * The stub keeps approval sessions in memory, standing in for the state that
 * a real PayPal server would hold: approval ids are single-use, unknown or
 * already-captured ids are declined.
 */
export class FakePaypalGateway implements PaypalGateway {
  private readonly approvals = new Map<string, { used: boolean }>();

  async createApproval(input: PaypalApprovalInput): Promise<PaypalApproval> {
    const approvalId = `PP-${randomBytes(8).toString('hex').toUpperCase()}`;
    this.approvals.set(approvalId, { used: false });
    return {
      approvalId,
      approvalUrl: `https://paypal.stubs.example/approve/${approvalId}?orderId=${input.orderId}&amount=${input.amountKopecks}`,
    };
  }

  async capturePayment(approvalId: string): Promise<PaypalCaptureOutcome> {
    const approval = this.approvals.get(approvalId);
    if (!approval || approval.used) {
      throw new PaymentDeclinedError('approval_not_found_or_already_captured');
    }
    approval.used = true;
    return { transactionId: `ppcap_${randomBytes(6).toString('hex')}` };
  }
}
