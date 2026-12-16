import { PaymentMethodDetails, PaymentsApi } from '../../payments';
import { PaymentGateway, PaymentMethod, PaymentOutcome } from '../application/ports';

function toPaymentsMethod(method: PaymentMethod): PaymentMethodDetails {
  switch (method.type) {
    case 'card':
      return { type: 'card', card: method.card };
    case 'paypal':
      return { type: 'paypal', paypal: { email: method.email } };
  }
}

/**
 * Anti-corruption adapter: translates the orders context's PaymentGateway port
 * into calls to the payments context's public API.
 */
export class PaymentGatewayAdapter implements PaymentGateway {
  constructor(private readonly payments: PaymentsApi) {}

  async charge(request: {
    orderId: string;
    amountKopecks: number;
    method: PaymentMethod;
  }): Promise<PaymentOutcome> {
    const result = await this.payments.charge({
      orderId: request.orderId,
      amountKopecks: request.amountKopecks,
      method: toPaymentsMethod(request.method),
    });
    return {
      approved: result.approved,
      paymentId: result.paymentId,
      method: result.method,
      declineReason: result.declineReason,
    };
  }
}
