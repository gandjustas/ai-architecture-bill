import { AppError } from '../../shared/errors';
import type { CardCharge, CardGateway, GatewayRefund } from '../ports';

export class StubCardGateway implements CardGateway {
  async charge(input: CardCharge): Promise<string | null> {
    switch (input.cardToken) {
      case 'tok_visa':
        return `stub-${input.orderId}`;
      case 'tok_declined':
        return null;
      default:
        throw new AppError('INVALID_INPUT', 'Use a supported test card token');
    }
  }

  async refund({ paymentReference }: GatewayRefund): Promise<string> {
    return `card-refund-${paymentReference}`;
  }
}
