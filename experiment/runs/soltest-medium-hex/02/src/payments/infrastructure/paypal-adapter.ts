import { AppError } from '../../shared/errors';
import type { GatewayRefund, PayPalCapture, PayPalGateway } from '../ports';
import type { PayPalApi } from './stub-paypal-api';

export class PayPalAdapter implements PayPalGateway {
  constructor(private readonly api: PayPalApi) {}

  async capture(input: PayPalCapture): Promise<string | null> {
    const { checkoutId } = await this.api.createCheckout({
      invoiceNumber: input.orderId,
      purchaseTotal: { currencyCode: 'RUB', minorUnits: input.amountKopecks },
    });
    const receipt = await this.api.captureCheckout(checkoutId, { approvalId: input.approvalId });
    switch (receipt.status) {
      case 'COMPLETED':
        return receipt.captureId;
      case 'DECLINED':
        return null;
      case 'INVALID_APPROVAL':
        throw new AppError('INVALID_INPUT', 'Use a supported PayPal test approval ID');
    }
  }

  async refund({ paymentReference, amountKopecks }: GatewayRefund): Promise<string> {
    const { refundId } = await this.api.refundCapture(paymentReference, {
      amount: { currencyCode: 'RUB', minorUnits: amountKopecks },
    });
    return refundId;
  }
}
