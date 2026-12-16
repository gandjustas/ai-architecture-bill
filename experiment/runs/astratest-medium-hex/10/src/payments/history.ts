import { Failure } from '../shared/domain'
import type { Actor } from '../users/application'
import type { CapturedPayment } from './application'

export interface PaymentEntry extends CapturedPayment { paymentId: string; orderId: string; refunded: boolean; refundedKopecks: number }
export interface PaymentReader { list(region: string | null): Promise<PaymentEntry[]> }

export class PaymentHistory {
  constructor(private reader: PaymentReader) {}
  list(actor: Actor) {
    if (actor.role !== 'support') throw new Failure('forbidden', 'Support role required')
    return this.reader.list(actor.region)
  }
}
