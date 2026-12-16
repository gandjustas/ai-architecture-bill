import { AppError } from '../shared/errors';
import type { User } from '../users/contract';
import type { Payment, PaymentsRepository } from './ports';

export interface OrderRegionDirectory {
  listIdsByRegion(region: string): Promise<string[]>;
}

export class PaymentHistory {
  constructor(
    private readonly repository: Pick<PaymentsRepository, 'listForOrders'>,
    private readonly orders: OrderRegionDirectory,
  ) {}

  async list(actor: Pick<User, 'role' | 'region'>): Promise<Payment[]> {
    if (actor.role !== 'support') throw new AppError('FORBIDDEN', 'Support role required');
    if (actor.region === null) throw new AppError('FORBIDDEN', 'A region must be assigned to this account');
    const orderIds = await this.orders.listIdsByRegion(actor.region);
    return this.repository.listForOrders(orderIds);
  }
}
