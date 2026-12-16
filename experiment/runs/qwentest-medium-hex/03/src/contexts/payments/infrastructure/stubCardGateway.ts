import { randomUUID } from 'node:crypto';
import { Currency } from '../../../shared/currency';
import { CardPaymentGateway } from '../application/ports';

const DECLINED_CARD = '4000000000000002';

/** Stub gateway: every well-formed card is approved except 4000000000000002; refunds always succeed. */
export class StubCardGateway implements CardPaymentGateway {
  async charge(input: {
    cardNumber: string;
    amountKopecks: number;
    currency: Currency;
  }): Promise<{ approved: boolean; transactionId: string }> {
    return {
      approved: input.cardNumber !== DECLINED_CARD,
      transactionId: `CARDTXN-${randomUUID()}`,
    };
  }

  async refund(_input: {
    transactionId: string;
    amountKopecks: number;
    currency: Currency;
  }): Promise<{ approved: boolean }> {
    return { approved: true };
  }
}
