import { requireActorRegion } from '../../../shared/access.js';
import type { Actor } from '../../../shared/access.js';
import { AppError } from '../../../shared/errors.js';
import type { PaymentReader, PaymentSummary } from './ports.js';

export class ListPayments {
  constructor(private readonly payments: PaymentReader) {}

  execute(actor: Actor): Promise<PaymentSummary[]> {
    if (actor.role !== 'support' && actor.role !== 'admin') {
      throw new AppError('FORBIDDEN', 'Insufficient permissions');
    }
    return this.payments.listPayments(requireActorRegion(actor));
  }
}
