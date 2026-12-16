import { CardAuthorization, CardProcessor } from '../application/ports';
import { Card } from '../domain/card';

/** Card numbers that the stub gateway declines, with the reason it reports. */
export const DECLINED_TEST_CARDS: Readonly<Record<string, string>> = {
  '4000000000000002': 'card_declined',
  '4000000000009995': 'insufficient_funds',
};

/** Payment gateway stub: approves every valid card except the well-known test cards above. */
export class StubCardProcessor implements CardProcessor {
  async authorize(request: { amountKopecks: number; card: Card; reference: string }): Promise<CardAuthorization> {
    const reason = DECLINED_TEST_CARDS[request.card.number];
    return reason ? { approved: false, declineReason: reason } : { approved: true };
  }
}
