import { Failure, stringField } from '../shared/domain'

export type PaymentMethod = 'card' | 'paypal'
export interface PaymentChoice { method: PaymentMethod; token: string }

export function paymentChoice(method: unknown = 'card', cardToken?: unknown, approvalToken?: unknown): PaymentChoice {
  if (method === 'card') return { method, token: stringField(cardToken, 'cardToken') }
  if (method === 'paypal') return { method, token: stringField(approvalToken, 'approvalToken') }
  throw new Failure('invalid', 'Unknown payment method')
}

export interface PaymentGateway {
  charge(orderId: string, amountKopecks: number, token: string): Promise<boolean>
}
export interface OrderPayment {
  pay(orderId: string, amountKopecks: number, choice: PaymentChoice): Promise<void>
}
export class Payments implements OrderPayment {
  constructor(private gateways: Record<PaymentMethod, PaymentGateway>) {}
  async pay(orderId: string, amountKopecks: number, choice: PaymentChoice) {
    if (!await this.gateways[choice.method].charge(orderId, amountKopecks, choice.token))
      throw new Failure('declined', choice.method === 'card' ? 'Card declined' : 'PayPal declined')
  }
}
