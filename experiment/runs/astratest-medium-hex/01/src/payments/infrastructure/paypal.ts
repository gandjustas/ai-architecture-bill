import type { PaymentGateway } from '../application'

interface CaptureRequest {
  merchantReference: string
  approvalToken: string
  amount: { currency: 'RUB'; value: string }
}

interface PayPalApi {
  capture(request: CaptureRequest): Promise<{ status: 'COMPLETED' | 'DENIED' }>
}

export class StubPayPalApi implements PayPalApi {
  async capture(request: CaptureRequest) {
    return { status: request.approvalToken === 'paypal_success' ? 'COMPLETED' as const : 'DENIED' as const }
  }
}

export class PayPalGateway implements PaymentGateway {
  constructor(private api: PayPalApi) {}
  async charge(orderId: string, amountKopecks: number, approvalToken: string) {
    const digits = String(amountKopecks).padStart(3, '0')
    const result = await this.api.capture({
      merchantReference: orderId,
      approvalToken,
      amount: { currency: 'RUB', value: digits.slice(0, -2) + '.' + digits.slice(-2) }
    })
    return result.status === 'COMPLETED'
  }
}
