import type { PaymentGateway } from '../application'
import type { Money } from '../../shared/money'
export class StubCardGateway implements PaymentGateway {
  async refund(paymentId: string, _amount: Money, _reason: string, returnId?: string) {
    return ['card-refund',paymentId,returnId].filter(Boolean).join('-')
  }
  async charge(_paymentId: string, _amount: Money, token: string) {
    return token === 'card_success'
  }
}
