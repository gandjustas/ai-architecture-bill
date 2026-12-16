import type { CardGateway } from '../application'
export class StubCardGateway implements CardGateway {
  async charge(_orderId: string, _amountKopecks: number, token: string) {
    return token === 'card_success'
  }
}
