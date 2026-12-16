import type { PaymentGateway } from '../application'
import { Currency, Money, decimalAmount } from '../../shared/money'

interface CaptureRequest {
  merchantReference: string
  approvalToken: string
  amount: { currency: Currency; value: string }
}

interface RefundRequest { merchantReference: string; amount: CaptureRequest['amount']; noteToPayer: string; requestId?: string }
interface PayPalApi {
  refundCapture(request: RefundRequest): Promise<{ refundId: string }>
  capture(request: CaptureRequest): Promise<{ status: 'COMPLETED' | 'DENIED' }>
}

export class StubPayPalApi implements PayPalApi {
  async refundCapture(request: RefundRequest) {
    return { refundId: ['paypal-refund',request.merchantReference,request.requestId].filter(Boolean).join('-') }
  }
  async capture(request: CaptureRequest) {
    return { status: request.approvalToken === 'paypal_success' ? 'COMPLETED' as const : 'DENIED' as const }
  }
}

export class PayPalGateway implements PaymentGateway {
  constructor(private api: PayPalApi) {}
  private amount(money: Money): CaptureRequest['amount'] {
    return { currency: money.currency, value: decimalAmount(money) }
  }
  async refund(paymentId: string, amount: Money, reason: string, returnId?: string) {
    const result = await this.api.refundCapture({merchantReference: paymentId, amount: this.amount(amount), noteToPayer: reason, requestId:returnId})
    return result.refundId
  }
  async charge(paymentId: string, amount: Money, approvalToken: string) {
    const result = await this.api.capture({
      merchantReference: paymentId,
      approvalToken,
      amount: this.amount(amount)
    })
    return result.status === 'COMPLETED'
  }
}
