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
  charge(paymentId: string, amount: Money, token: string): Promise<boolean>
  refund(paymentId: string, amount: Money, reason: string): Promise<string>
}
export interface CapturedPayment extends Money { method: PaymentMethod }
export interface PaymentRepository {
  recordPayment(orderId: string, payment: CapturedPayment): Promise<string>
  findPayments(orderId: string): Promise<(CapturedPayment & {paymentId: string})[]>
  recordRefund(paymentId: string, providerReference: string, reason: string): Promise<void>
}
export interface OrderPayment {
  pay(orderId: string, amount: Money, choice: PaymentChoice): Promise<void>
  refund(orderId: string, paidKopecks: number, reason: string): Promise<void>
}
export class Payments implements OrderPayment {
  constructor(private gateways: Record<PaymentMethod, PaymentGateway>, private repo: PaymentRepository) {}
  async pay(orderId: string, amount: Money, choice: PaymentChoice) {
    const paymentId = await this.repo.recordPayment(orderId, {method: choice.method, ...amount})
    if (!await this.gateways[choice.method].charge(paymentId, amount, choice.token))
      throw new Failure('declined', choice.method === 'card' ? 'Card declined' : 'PayPal declined')
  }
  async refund(orderId: string, paidKopecks: number, reason: string) {
    const payments = await this.repo.findPayments(orderId)
    if (payments.reduce((sum, p) => sum + p.minorUnits, 0) !== paidKopecks)
      throw new Failure('conflict', 'Original payment records are incomplete')
    for (const payment of payments) {
      const reference = await this.gateways[payment.method].refund(payment.paymentId, payment, reason)
      await this.repo.recordRefund(payment.paymentId, reference, reason)
    }
  }
}
