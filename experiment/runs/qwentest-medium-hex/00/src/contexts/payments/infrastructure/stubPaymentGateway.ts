import { PaymentGateway } from '../application/ports';

const DECLINED_CARD = '4000000000000002';

/** Stub gateway: every well-formed card is approved except 4000000000000002. */
export class StubPaymentGateway implements PaymentGateway {
  async charge(input: { cardNumber: string; amountKopecks: number }): Promise<{ approved: boolean }> {
    return { approved: input.cardNumber !== DECLINED_CARD };
  }
}
