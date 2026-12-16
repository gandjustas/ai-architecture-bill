import type { PaymentGateway } from '../application'

interface CaptureRequest {
  merchantReference: string
  approvalToken: string
  amount: { currency: 'RUB'; value: string }
}

interface PayPalApi {
  refundCapture(request: { merchantReference: string; amount: CaptureRequest['amount'] }): Promise<{ refundId: string }>
  capture(request: CaptureRequest): Promise<{ status: 'COMPLETED' | 'DENIED' }>
}

export class StubPayPalApi implements PayPalApi {
  async refundCapture(request: { merchantReference: string; amount: CaptureRequest['amount'] }) {
    return { refundId: 'paypal-refund-' + request.merchantReference }
  }
  async capture(request: CaptureRequest) {
    return { status: request.approvalToken === 'paypal_success' ? 'COMPLETED' as const : 'DENIED' as const }
  }
}

export class PayPalGateway implements PaymentGateway {
  constructor(private api: PayPalApi) {}
  private amount(kopecks: number): CaptureRequest['amount'] {
    const digits = String(kopecks).padStart(3, '0')
    return { currency: 'RUB', value: digits.slice(0, -2) + '.' + digits.slice(-2) }
  }
  async refund(orderId: string, amountKopecks: number) {
    const result = await this.api.refundCapture({merchantReference: orderId, amount: this.amount(amountKopecks)})
    return result.refundId
  }
  async charge(orderId: string, amountKopecks: number, approvalToken: string) {
    const result = await this.api.capture({
      merchantReference: orderId,
      approvalToken,
      amount: this.amount(amountKopecks)
    })
    return result.status === 'COMPLETED'
  }
}
