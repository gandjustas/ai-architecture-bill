import { Failure, stringField } from '../shared/domain'
import type { Money } from '../shared/money'

export type PaymentMethod = 'card' | 'paypal'
export interface PaymentChoice { method: PaymentMethod; token: string }

export function paymentChoice(method: unknown = 'card', cardToken?: unknown, approvalToken?: unknown): PaymentChoice {
  if (method === 'card') return { method, token: stringField(cardToken, 'cardToken') }
  if (method === 'paypal') return { method, token: stringField(approvalToken, 'approvalToken') }
  throw new Failure('invalid', 'Unknown payment method')
}

export interface PaymentGateway {
  charge(orderId: string, amount: Money, token: string): Promise<boolean>
  refund(orderId: string, amount: Money, reason: string): Promise<string>
}
export interface CapturedPayment extends Money { method: PaymentMethod }
export interface PaymentRepository {
  recordPayment(orderId: string, payment: CapturedPayment): Promise<void>
  findPayment(orderId: string): Promise<CapturedPayment | undefined>
  recordRefund(orderId: string, providerReference: string, reason: string): Promise<void>
}
export interface OrderPayment {
  pay(orderId: string, amount: Money, choice: PaymentChoice): Promise<void>
  refund(orderId: string, reason: string): Promise<void>
}
export class Payments implements OrderPayment {
  constructor(private gateways: Record<PaymentMethod, PaymentGateway>, private repo: PaymentRepository) {}
  async pay(orderId: string, amount: Money, choice: PaymentChoice) {
    if (!await this.gateways[choice.method].charge(orderId, amount, choice.token))
      throw new Failure('declined', choice.method === 'card' ? 'Card declined' : 'PayPal declined')
    await this.repo.recordPayment(orderId, {method: choice.method, ...amount})
  }
  async refund(orderId: string, reason: string) {
    const payment = await this.repo.findPayment(orderId)
    if (!payment) throw new Failure('conflict', 'Original payment provider is unknown')
    const reference = await this.gateways[payment.method].refund(orderId, payment, reason)
    await this.repo.recordRefund(orderId, reference, reason)
  }
}
