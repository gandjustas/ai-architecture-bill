import { AppError } from '../shared/errors';
import type { Role } from '../users/contract';
import type { Payment, PaymentsRepository } from './ports';

export class PaymentHistory {
  constructor(private readonly repository: Pick<PaymentsRepository, 'list'>) {}

  async list(role: Role): Promise<Payment[]> {
    if (role !== 'support') throw new AppError('FORBIDDEN', 'Support role required');
    return this.repository.list();
  }
}
