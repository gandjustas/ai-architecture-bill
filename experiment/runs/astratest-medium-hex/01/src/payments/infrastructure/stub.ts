import type { PaymentGateway } from '../application'
export class StubCardGateway implements PaymentGateway {
  async charge(_orderId: string, _amountKopecks: number, token: string) {
    return token === 'card_success'
  }
}
