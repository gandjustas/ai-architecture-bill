import { AppError } from '../../../shared/errors.js';
import type { CardCharge, CardGateway, CardPayments } from './ports.js';

export class ChargeCard implements CardPayments {
  constructor(private readonly gateway: CardGateway) {}

  async charge(input: CardCharge): Promise<string> {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(input.cardToken)) {
      throw new AppError('INVALID_INPUT', 'Provide a valid card token');
    }
    const result = await this.gateway.charge(input);
    if (!result.approved) {
      throw new AppError('PAYMENT_DECLINED', 'Card payment declined');
    }
    return result.reference;
  }
}
