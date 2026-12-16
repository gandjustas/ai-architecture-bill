import { AppError } from '../../../shared/errors.js';
import type {
  CardPayments, OrderPaymentRequest, PaymentDetails, PaymentService, PayPalOrdersApi,
} from './ports.js';

export class PayForOrder implements PaymentService {
  constructor(
    private readonly cards: CardPayments,
    private readonly paypal: PayPalOrdersApi,
  ) {}

  async pay(order: OrderPaymentRequest, details: PaymentDetails): Promise<string> {
    if (details.method === 'card') {
      return this.cards.charge({ ...order, cardToken: details.cardToken });
    }

    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(details.approvalToken)) {
      throw new AppError('INVALID_INPUT', 'Provide a valid PayPal approval token');
    }
    const kopecks = BigInt(order.amountKopecks);
    const rubles = kopecks / 100n;
    const fraction = (kopecks % 100n).toString().padStart(2, '0');
    const checkout = await this.paypal.createOrder({
      intent: 'CAPTURE',
      purchaseUnit: {
        referenceId: order.orderId,
        amount: { currencyCode: 'RUB', value: `${rubles}.${fraction}` },
      },
    });
    const result = await this.paypal.captureOrder(checkout.id, details.approvalToken);
    if (result.status !== 'COMPLETED') {
      throw new AppError('PAYMENT_DECLINED', 'PayPal payment declined');
    }
    return result.captureId;
  }
}
