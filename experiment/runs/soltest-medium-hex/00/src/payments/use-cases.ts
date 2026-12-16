import { AppError } from '../shared/errors';
import type { CardCharge, CardGateway, PaymentsRepository } from './ports';

export class Payments {
  constructor(private readonly gateway: CardGateway, private readonly repository: PaymentsRepository) {}

  async charge(input: CardCharge): Promise<void> {
    const reference = await this.gateway.charge(input);
    if (reference === null) throw new AppError('PAYMENT_DECLINED', 'Card payment declined');
    await this.repository.insert({ orderId: input.orderId, amountKopecks: input.amountKopecks, reference });
  }
}
