import type { PaymentGateway } from '../application'
import type { Money } from '../../shared/money'
export class StubCardGateway implements PaymentGateway {
  async refund(paymentId: string, _amount: Money, _reason: string) {
    return 'card-refund-' + paymentId
  }
  async charge(_paymentId: string, _amount: Money, token: string) {
    return token === 'card_success'
  }
}
