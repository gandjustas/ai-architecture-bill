import { PaymentsApi } from '../../payments';
import { CardData, PaymentGateway, PaymentOutcome } from '../application/ports';

/**
 * Anti-corruption adapter: translates the orders context's PaymentGateway port
 * into calls to the payments context's public API.
 */
export class PaymentGatewayAdapter implements PaymentGateway {
  constructor(private readonly payments: PaymentsApi) {}

  async charge(request: {
    orderId: string;
    amountKopecks: number;
    card: CardData;
  }): Promise<PaymentOutcome> {
    const result = await this.payments.charge(request);
    return {
      approved: result.approved,
      paymentId: result.paymentId,
      declineReason: result.declineReason,
    };
  }
}
