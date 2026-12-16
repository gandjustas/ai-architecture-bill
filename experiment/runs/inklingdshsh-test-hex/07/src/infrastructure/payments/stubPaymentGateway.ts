import { randomUUID } from 'node:crypto';
import type { PaymentGateway } from '../../contexts/payments/ports/paymentGateway.js';
import type { Currency } from '../../shared/currency.js';

/** Stub payment gateway: always succeeds for positive amounts, never touches
 *  any external system. A failing implementation can be injected in tests. */
export class StubPaymentGateway implements PaymentGateway {
  async charge(input: { amountKopecks: number; currency: Currency }): Promise<{
    success: boolean;
    providerRef?: string;
    failureReason?: string;
  }> {
    if (!Number.isInteger(input.amountKopecks) || input.amountKopecks <= 0) {
      return { success: false, failureReason: 'invalid amount' };
    }
    return { success: true, providerRef: `stub-${randomUUID()}` };
  }

  async refund(input: { amountKopecks: number; currency: Currency; chargeRef?: string }): Promise<{
    success: boolean;
    providerRef?: string;
    failureReason?: string;
  }> {
    if (!Number.isInteger(input.amountKopecks) || input.amountKopecks <= 0) {
      return { success: false, failureReason: 'invalid amount' };
    }
    return { success: true, providerRef: `stub-refund-${randomUUID()}` };
  }
}
