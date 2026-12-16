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
  refund(paymentId: string, amount: Money, reason: string, returnId?: string): Promise<string>
}
export interface CapturedPayment extends Money { method: PaymentMethod }
export interface PaymentRepository {
  recordPayment(orderId: string, payment: CapturedPayment): Promise<string>
  refundablePayments(orderId: string): Promise<(CapturedPayment & {paymentId: string})[]>
  recordRefund(paymentId: string, reference: string, amount: number, reason: string, returnId?: string): Promise<void>
}
export interface OrderPayment {
  pay(orderId: string, amount: Money, choice: PaymentChoice): Promise<void>
  refund(orderId: string, amountKopecks: number, reason: string, returnId?: string): Promise<void>
}
export class Payments implements OrderPayment {
  constructor(private gateways: Record<PaymentMethod, PaymentGateway>, private repo: PaymentRepository) {}
  async pay(orderId: string, amount: Money, choice: PaymentChoice) {
    const paymentId = await this.repo.recordPayment(orderId, {method: choice.method, ...amount})
    if (!await this.gateways[choice.method].charge(paymentId, amount, choice.token))
      throw new Failure('declined', choice.method === 'card' ? 'Card declined' : 'PayPal declined')
  }
  async refund(orderId: string, amountKopecks: number, reason: string, returnId?: string) {
    const payments = await this.repo.refundablePayments(orderId)
    const available = payments.reduce((sum, p) => sum + BigInt(p.minorUnits), 0n)
    const requested = BigInt(amountKopecks)
    if (requested > available)
      throw new Failure('conflict', 'Original payment records are incomplete')
    let cumulative = 0n
    let allocated = 0n
    for (const payment of payments) {
      cumulative += BigInt(payment.minorUnits)
      const target = cumulative * requested / available
      const share = Number(target - allocated)
      allocated = target
      if (!share) continue
      const money = {minorUnits:share,currency:payment.currency}
      const reference = await this.gateways[payment.method].refund(payment.paymentId,money,reason,returnId)
      await this.repo.recordRefund(payment.paymentId,reference,share,reason,returnId)
    }
  }
}
