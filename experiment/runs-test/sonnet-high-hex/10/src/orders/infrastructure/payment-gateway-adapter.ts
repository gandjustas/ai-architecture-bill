import { Currency } from '../../shared/kernel/money';
import { PaymentMethodDetails, PaymentsApi } from '../../payments';
import { PaymentGateway, PaymentMethod, PaymentOutcome, RefundOutcome } from '../application/ports';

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
    currency: Currency;
    method: PaymentMethod;
    region: string | null;
  }): Promise<PaymentOutcome> {
    const result = await this.payments.charge({
      orderId: request.orderId,
      amountKopecks: request.amountKopecks,
      currency: request.currency,
      method: toPaymentsMethod(request.method),
      region: request.region,
    });
    return {
      approved: result.approved,
      paymentId: result.paymentId,
      method: result.method,
      declineReason: result.declineReason,
    };
  }

  async refund(request: { orderId: string; reason: string; totalKopecks?: number }): Promise<RefundOutcome> {
    const result = await this.payments.refund({
      orderId: request.orderId,
      reason: request.reason,
      totalKopecks: request.totalKopecks,
    });
    return {
      succeeded: result.succeeded,
      refunds: result.refunds.map((r) => ({
        refundId: r.refundId,
        method: r.method,
        amountKopecks: r.amountKopecks,
        currency: r.currency,
      })),
      refundedKopecks: result.refundedKopecks,
      failureReason: result.failureReason,
    };
  }
}
