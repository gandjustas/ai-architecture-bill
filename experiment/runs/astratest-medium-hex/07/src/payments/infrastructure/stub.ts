import type { PaymentGateway } from '../application'
import type { Money } from '../../shared/money'
export class StubCardGateway implements PaymentGateway {
  async refund(orderId: string, _amount: Money, _reason: string) {
    return 'card-refund-' + orderId
  }
  async charge(_orderId: string, _amount: Money, token: string) {
    return token === 'card_success'
  }
}
