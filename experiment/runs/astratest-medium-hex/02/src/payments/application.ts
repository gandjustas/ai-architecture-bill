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
  refund(orderId: string, amountKopecks: number): Promise<string>
}
export interface CapturedPayment { method: PaymentMethod; amountKopecks: number }
export interface PaymentRepository {
  recordPayment(orderId: string, payment: CapturedPayment): Promise<void>
  findPayment(orderId: string): Promise<CapturedPayment | undefined>
  recordRefund(orderId: string, providerReference: string): Promise<void>
}
export interface OrderPayment {
  pay(orderId: string, amountKopecks: number, choice: PaymentChoice): Promise<void>
  refund(orderId: string): Promise<void>
}
export class Payments implements OrderPayment {
  constructor(private gateways: Record<PaymentMethod, PaymentGateway>, private repo: PaymentRepository) {}
  async pay(orderId: string, amountKopecks: number, choice: PaymentChoice) {
    if (!await this.gateways[choice.method].charge(orderId, amountKopecks, choice.token))
      throw new Failure('declined', choice.method === 'card' ? 'Card declined' : 'PayPal declined')
    await this.repo.recordPayment(orderId, {method: choice.method, amountKopecks})
  }
  async refund(orderId: string) {
    const payment = await this.repo.findPayment(orderId)
    if (!payment) throw new Failure('conflict', 'Original payment provider is unknown')
    const reference = await this.gateways[payment.method].refund(orderId, payment.amountKopecks)
    await this.repo.recordRefund(orderId, reference)
  }
}
