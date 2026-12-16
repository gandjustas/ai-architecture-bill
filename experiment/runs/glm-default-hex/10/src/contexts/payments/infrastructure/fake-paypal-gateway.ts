import { randomBytes } from 'node:crypto';
import { PaymentDeclinedError } from '../../domain/errors';
import {
  PaypalApproval,
  PaypalApprovalInput,
  PaypalCaptureOutcome,
  PaypalGateway,
  PaypalRefundInput,
  PaypalRefundOutcome,
} from '../../application/ports/payment-gateway';

/**
 * Adapter: PayPal API stub. Unlike the card gateway, PayPal is a
 * redirect-based approval flow with its own API:
 *   1. createApproval() — creates an approval session (approvalId + URL);
 *   2. capturePayment() — executes the payment after the buyer approved;
 *   3. refund()         — refunds a previous capture.
 * The stub keeps approval sessions and captures in memory, standing in for
 * the state a real PayPal server would hold: approval ids are single-use,
 * captures can be refunded only once, unknown ids are declined.
 */
export class FakePaypalGateway implements PaypalGateway {
  private readonly approvals = new Map<string, { used: boolean }>();
  private readonly captures = new Map<string, { refunded: boolean }>();

  async createApproval(input: PaypalApprovalInput): Promise<PaypalApproval> {
    const approvalId = `PP-${randomBytes(8).toString('hex').toUpperCase()}`;
    this.approvals.set(approvalId, { used: false });
    return {
      approvalId,
      approvalUrl: `https://paypal.stubs.example/approve/${approvalId}?orderId=${input.orderId}&currency=${input.currency}&amount=${input.amountMinor}`,
    };
  }

  async capturePayment(approvalId: string): Promise<PaypalCaptureOutcome> {
    const approval = this.approvals.get(approvalId);
    if (!approval || approval.used) {
      throw new PaymentDeclinedError('approval_not_found_or_already_captured');
    }
    approval.used = true;
    const transactionId = `ppcap_${randomBytes(6).toString('hex')}`;
    this.captures.set(transactionId, { refunded: false });
    return { transactionId };
  }

  async refund(input: PaypalRefundInput): Promise<PaypalRefundOutcome> {
    const capture = this.captures.get(input.captureTransactionId);
    if (!capture || capture.refunded) {
      throw new PaymentDeclinedError('capture_not_found_or_already_refunded');
    }
    capture.refunded = true;
    return { refundTransactionId: `ppref_${randomBytes(6).toString('hex')}` };
  }
}
