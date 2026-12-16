import { Actor } from '../users/contracts';
import { Failure } from '../shared/errors';
import { CapturedPayment } from './application';

export interface PaymentEntry extends CapturedPayment {
  orderId: string;
  refunded: boolean;
  refundedMinorUnits: number;
}
export interface PaymentReader {
  list(region: string | null): Promise<PaymentEntry[]>;
}
export class ListPayments {
  constructor(private reader: PaymentReader) {}

  execute(actor: Actor) {
    if (actor.role !== 'support') throw new Failure('forbidden', 'Реестр платежей доступен поддержке');
    return this.reader.list(actor.region);
  }
}
